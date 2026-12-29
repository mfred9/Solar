// N154 fix2 (N154-1/N154-2): sem parâmetros sem full scan,
// paginação corta no índice, cache status invalidada por mutação e
// rotulada no texto dentro do TTL. Fixture sintética, sem dados reais.
const test = require('node:test');
const assert = require('node:assert');

const row = () => ({ c: Array(96).fill(1), i: Array(96).fill(0.5), s: 'R' });
const iso = d => d.toISOString().slice(0, 10);
function lastDays(n) {
  const out = [], today = new Date();
  for (let k = n - 1; k >= 0; k--) out.push(iso(new Date(today - k * 86400000)));
  return out;
}
function fakeRedis(days) {
  const store = new Map(days.map(d => ['eredes:day:' + d, row()]));
  const zsets = new Map();
  const calls = { zrange: [], fetched: 0, zcount: 0 };
  return {
    calls, store,
    async zrange(key, min, max, opts = {}) {
      calls.zrange.push([key, min, max, opts]);
      let all = key === 'eredes:days'
        ? [...store.keys()].map(k => k.slice(11)).sort()
        : [...(zsets.get(key) || new Map()).keys()].sort();
      if (opts.byScore) {
        const lo = min === '-inf' ? -Infinity : min, hi = max === '+inf' ? Infinity : max;
        all = all.filter(d => { const s = Number(String(d).replace(/-/g, '')); return s >= lo && s <= hi; });
        if (opts.limit) all = all.slice(opts.limit.offset, opts.limit.offset + opts.limit.count);
        return all;
      }
      return all.slice(min, max === -1 ? undefined : max + 1);
    },
    async zcount(key, min, max) {
      calls.zcount++;
      const lo = min === '-inf' ? -Infinity : min, hi = max === '+inf' ? Infinity : max;
      return [...store.keys()].map(k => k.slice(11))
        .filter(d => { const s = Number(d.replace(/-/g, '')); return s >= lo && s <= hi; }).length;
    },
    async zcard(key) { return key === 'eredes:days' ? [...store.keys()].filter(k => k.startsWith('eredes:day:')).length : (zsets.get(key) || new Map()).size; },
    async mget(...keys) { calls.fetched += keys.length; return keys.map(k => store.get(k) ?? null); },
    async get(k) { return store.get(k) ?? null; },
    async set(k, v, opts = {}) {
      if (opts.nx && store.has(k)) return null;
      store.set(k, v); return 'OK';
    },
    async del(k) { return store.delete(k) ? 1 : 0; },
    async incr(k) { const v = (store.get(k) || 0) + 1; store.set(k, v); return v; },
    async zadd(key, { score, member }) {
      if (!zsets.has(key)) zsets.set(key, new Map());
      zsets.get(key).set(member, score); return 1;
    },
    async zrem(key, member) { const z = zsets.get(key); return z && z.delete(member) ? 1 : 0; },
  };
}
function loadHandler(path, redis, fox) {
  const Module = require('node:module');
  const orig = Module._load;
  Module._load = function (req, ...a) {
    if (req.endsWith('lib/db')) return { authOk: async () => true, redis: () => redis };
    if (req.endsWith('lib/fox')) return fox;
    return orig.call(this, req, ...a);
  };
  delete require.cache[require.resolve(path)];
  const h = require(path);
  Module._load = orig;
  return h;
}
async function call(h, query = {}) {
  let body; const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(b) { body = b; return this; } };
  await h({ query }, res);
  return { code: res.c, body };
}

test('N154-1 data: sem parâmetros limitado; paginação corta no índice antes do fetch', async () => {
  const days = lastDays(800);
  const redis = fakeRedis(days);
  const data = loadHandler('../api/data', redis);
  const def = await call(data, {});
  assert.equal(def.code, 200);
  assert.ok(def.body.days.length <= 366, `sem parâmetros devolveu ${def.body.days.length} dias (full scan)`);
  assert.ok(redis.calls.fetched <= 366, `fetch de ${redis.calls.fetched} dias sem parâmetros`);
  assert.equal(def.body.meta.totalDays, 366); // total do período por omissão
  assert.ok(def.body.meta.from && def.body.meta.to, 'período por omissão não declarado');
  assert.ok(def.body.meta.limit >= 1 && def.body.meta.limit <= 366);
  // página no fim: só os dias da página são buscados, corte no índice
  redis.calls.fetched = 0; redis.calls.zrange.length = 0;
  const page = await call(data, { limit: '10', offset: '790' });
  assert.equal(page.body.days.length, 10);
  assert.equal(page.body.days[0].d, days[790]);
  assert.equal(redis.calls.fetched, 10, `paginação buscou ${redis.calls.fetched} dias para página de 10`);
  assert.ok(redis.calls.zrange.some(([, , , o]) => o && o.limit && o.limit.offset === 790 && o.limit.count === 10),
    'zrange sem LIMIT offset/count: corte não foi no índice');
  assert.equal(page.body.meta.hasMore, false);
  // período explícito continua a funcionar e também corta no índice
  redis.calls.fetched = 0;
  const per = await call(data, { from: days[0], to: days[799], limit: '5', offset: '5' });
  assert.equal(per.body.days.length, 5);
  assert.equal(per.body.days[0].d, days[5]);
  assert.equal(redis.calls.fetched, 5);
});

test('N154-1 potência: sem parâmetros limitado ao período por omissão', async () => {
  const days = lastDays(800);
  const redis = fakeRedis(days);
  const pot = loadHandler('../api/potencia', redis);
  const def = await call(pot, { t: '0.5' });
  assert.equal(def.code, 200);
  assert.ok(redis.calls.fetched <= 366, `potência sem parâmetros buscou ${redis.calls.fetched} dias (full scan)`);
  assert.ok(def.body.days <= 366);
  assert.ok(def.body.meta.from && def.body.meta.to, 'período por omissão não declarado em meta');
  // período explícito continua a cobrir o que foi pedido
  redis.calls.fetched = 0;
  const all = await call(pot, { t: '0.5', from: days[0], to: days[799] });
  assert.equal(all.body.days, 800);
  assert.equal(redis.calls.fetched, 800);
});

test('N154-2 cache status: rotulada no texto dentro do TTL e invalidada por mutação', async () => {
  const days = lastDays(3);
  const redis = fakeRedis(days);
  let foxCalls = 0;
  const fox = { foxReport: async () => { foxCalls++; return { ok: true }; } };
  const status = loadHandler('../api/status', redis, fox);
  const first = await call(status);
  assert.equal(first.body.cache.cached, false);
  assert.doesNotMatch(first.body.db.text, /cache/);
  const second = await call(status);
  assert.equal(second.body.cache.cached, true);
  assert.equal(foxCalls, 1, 'dentro do TTL devia servir da cache');
  assert.match(second.body.db.text, /cache de há \d+ s/, 'cache dentro do TTL sem rótulo no texto');
  assert.match(second.body.fox.text, /cache de há \d+ s/);
  // mutação real (upload/fatura/excedente/import/delete/restore/migração
  // passam todas por auditBegin/auditFinish) invalida a cache
  const { auditBegin, auditFinish } = require('../lib/audit');
  const pend = await auditBegin(redis, 'upload', 'eredes', '1', 'fixture');
  redis.store.set('eredes:day:' + iso(new Date(Date.now() + 86400000)), row());
  await auditFinish(redis, pend);
  const third = await call(status);
  assert.equal(third.body.cache.cached, false, 'cache não invalidou após mutação');
  assert.equal(foxCalls, 2);
  assert.match(third.body.db.text, /4 dias guardados/);
  assert.doesNotMatch(third.body.db.text, /cache/);
});
