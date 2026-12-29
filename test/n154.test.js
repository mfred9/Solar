// N154/A9: performance/quota com histórico sintético, sem dados reais.
const test = require('node:test');
const assert = require('node:assert');
const { parsePeriod, topK, statusCache, monthlyAggregate } = require('../lib/perf');

const row = (kw = 1) => ({ c: Array(96).fill(kw), i: Array(96).fill(0.5), s: 'R' });
function fakeRedis(days) {
  const store = new Map(days.map(d => ['eredes:day:' + d, row()]));
  const calls = { zrange: [], mget: 0, fetched: 0 };
  return {
    calls, store,
    async zrange(key, min, max, opts) {
      calls.zrange.push([min, max, opts]);
      const all = [...store.keys()].map(k => k.slice(11)).sort();
      if (opts && opts.byScore) {
        const lo = min === '-inf' ? -Infinity : min, hi = max === '+inf' ? Infinity : max;
        return all.filter(d => { const s = Number(d.replace(/-/g, '')); return s >= lo && s <= hi; });
      }
      return all;
    },
    async mget(...keys) { calls.mget++; calls.fetched += keys.length; return keys.map(k => store.get(k) || null); },
    async zcard() { return store.size; },
  };
}
function dates(years) {
  const out = [];
  for (let y = 2016; y < 2016 + years; y++)
    for (let m = 1; m <= 12; m++)
      for (let d = 1; d <= 28; d++) out.push(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  return out;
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
async function call(h, query) {
  let body; const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(b) { body = b; return this; } };
  await h({ query }, res);
  return { code: res.c, body };
}

test('período: fronteiras inclusivas, inválido/invertido rejeitado', () => {
  assert.deepEqual(parsePeriod({ from: '2026-01-01', to: '2026-01-01' }), { from: '2026-01-01', to: '2026-01-01' });
  assert.match(parsePeriod({ from: '2026-02-31' }).error, /from/);
  assert.match(parsePeriod({ from: '2026-02-01', to: '2026-01-01' }).error, /invertido/);
});

test('histórico 1/5/10 anos: período só busca o período, agregado mensal limitado', async () => {
  for (const years of [1, 5, 10]) {
    const all = dates(years);
    const redis = fakeRedis(all);
    const data = loadHandler('../api/data', redis);
    const one = await call(data, { from: '2016-03-01', to: '2016-03-28' });
    assert.equal(one.code, 200);
    assert.equal(one.body.days.length, 28);
    assert.equal(redis.calls.fetched, 28, `${years} anos: fetch fora do período`);
    assert.equal(one.body.meta.redisCommands, 3); // zcount+zrange+mget (N154-1)
    const agg = await call(data, { aggregate: 'month' });
    assert.equal(agg.body.months.length, years * 12);
    assert.equal(agg.body.months[0].days, 28);
    assert.equal(agg.body.months[0].c, 672); // 28 dias × 96 × 1 kW / 4
    assert.equal(agg.body.meta.incomplete, false);
    const page = await call(data, { limit: '10', offset: String(all.length - 5) });
    assert.equal(page.body.days.length, 5);
    assert.equal(page.body.meta.hasMore, false);
    assert.equal((await call(data, { limit: '0' })).code, 400);
    assert.equal((await call(data, { aggregate: 'year' })).code, 400);
  }
});

test('linha em falta/inválida marca incomplete, nunca zero', async () => {
  const redis = fakeRedis(['2026-01-01', '2026-01-02']);
  redis.store.set('eredes:day:2026-01-02', { c: [1], i: [1], s: 'R' });
  const data = loadHandler('../api/data', redis);
  const r = await call(data, {});
  assert.equal(r.body.days.length, 1);
  assert.equal(r.body.meta.missingDays, 1);
  assert.equal(r.body.meta.incomplete, true);
  const agg = monthlyAggregate();
  agg.add('2026-01-01', row()); agg.add('2026-01-02', null);
  assert.equal(agg.list()[0].complete, false);
});

test('top-K limitado e estável; potência por período sem guardar todos', async () => {
  const top = topK(10);
  for (let n = 0; n < 100000; n++) top.add({ date: '2026-01-01', time: '00:00', kw: n % 97 });
  assert.equal(top.size, 10);
  assert.equal(top.list()[0].kw, 96);
  const redis = fakeRedis(dates(2));
  // pico conhecido num dia, empate cronológico primeiro
  const hot = row(1); hot.c[40] = 9; hot.c[41] = 9;
  redis.store.set('eredes:day:2017-06-15', hot);
  const pot = loadHandler('../api/potencia', redis);
  const r = await call(pot, { t: '0.5,2', from: '2017-01-01', to: '2017-12-31', k: '10' });
  assert.equal(r.body.peaks.length, 10);
  assert.equal(r.body.peaks[0].kw, 9);
  assert.equal(r.body.peaks[0].time, '10:00');
  assert.equal(r.body.thresholds[0].days, 336);
  assert.equal(r.body.thresholds[1].count, 2);
  assert.equal(redis.calls.fetched, 336);
  assert.equal((await call(pot, { k: '0' })).code, 400);
  assert.equal((await call(pot, { k: '51' })).code, 400);
});

test('cache status: TTL, single-flight, expirada e stale rotulado', async () => {
  let n = 0;
  const cache = statusCache(1000);
  const refresh = async () => { n++; return { v: n }; };
  const [a, b] = await Promise.all([cache.get(refresh, 0), cache.get(refresh, 0)]);
  assert.equal(n, 1); assert.equal(a.value.v, 1); assert.equal(b.value.v, 1);
  const hit = await cache.get(refresh, 500);
  assert.equal(hit.cached, true); assert.equal(n, 1);
  const expired = await cache.get(refresh, 1500);
  assert.equal(expired.cached, false); assert.equal(expired.value.v, 2);
  const stale = await cache.get(async () => { throw new Error('fox lento'); }, 10000);
  assert.equal(stale.stale, true); assert.equal(stale.value.v, 2); assert.ok(stale.ageMs > 0);
});

test('Fox lento: timeout aborta e retry limitado; erro errno não repete', async () => {
  process.env.FOX_API_KEY = 'sintetica'; process.env.FOX_SN = 'SN-SINTETICO';
  process.env.FOX_TIMEOUT_MS = '100'; process.env.FOX_RETRIES = '1';
  delete require.cache[require.resolve('../lib/fox')];
  const { foxReport } = require('../lib/fox');
  const origFetch = global.fetch;
  let calls = 0;
  global.fetch = (url, opts) => { calls++; return new Promise((_, rej) => opts.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); })); };
  const slow = await foxReport(2026, 1);
  assert.equal(slow.ok, false); assert.equal(slow.timeout, true); assert.equal(calls, 2);
  calls = 0;
  global.fetch = async () => { calls++; return { status: 200, text: async () => JSON.stringify({ errno: 40257, msg: 'limite' }) }; };
  const errno = await foxReport(2026, 1);
  assert.equal(errno.ok, false); assert.equal(calls, 1);
  calls = 0;
  global.fetch = async () => {
    calls++;
    if (calls === 1) return { status: 503, text: async () => 'indisponível' };
    return { status: 200, text: async () => JSON.stringify({ errno: 0, result: [{ variable: 'generation', values: [1] }] }) };
  };
  const retried = await foxReport(2026, 1);
  assert.equal(retried.ok, true); assert.equal(calls, 2);
  global.fetch = origFetch;
  delete process.env.FOX_TIMEOUT_MS; delete process.env.FOX_RETRIES;
});
