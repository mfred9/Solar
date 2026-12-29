// N154 fix (N179/N180): retry Fox em 5xx/429 com JSON e paginação
// sem contorno do teto. Fixture sintética, sem dados reais.
const test = require('node:test');
const assert = require('node:assert');

const row = () => ({ c: Array(96).fill(1), i: Array(96).fill(0.5), s: 'R' });
function loadData(redis) {
  const Module = require('node:module');
  const orig = Module._load;
  Module._load = function (req, ...a) {
    if (req.endsWith('lib/db')) return { authOk: async () => true, redis: () => redis };
    return orig.call(this, req, ...a);
  };
  delete require.cache[require.resolve('../api/data')];
  const h = require('../api/data');
  Module._load = orig;
  return h;
}
async function call(h, query) {
  let body; const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(b) { body = b; return this; } };
  await h({ query }, res);
  return { code: res.c, body };
}

test('Fox: HTTP 503/429 com corpo JSON errno repete; errno em 200 não repete', async () => {
  process.env.FOX_API_KEY = 'x'; process.env.FOX_SN = 'y';
  process.env.FOX_TIMEOUT_MS = '100'; process.env.FOX_RETRIES = '1';
  delete require.cache[require.resolve('../lib/fox')];
  const { foxReport } = require('../lib/fox');
  const origFetch = global.fetch;
  for (const status of [503, 429]) {
    let calls = 0;
    global.fetch = async () => {
      calls++;
      if (calls === 1) return { status, text: async () => JSON.stringify({ errno: 500, msg: 'busy' }) };
      return { status: 200, text: async () => JSON.stringify({ errno: 0, result: [{ variable: 'generation', values: [1] }] }) };
    };
    const r = await foxReport(2026, 1);
    assert.equal(r.ok, true, `HTTP ${status} JSON devia repetir e recuperar`);
    assert.equal(calls, 2);
  }
  // 5xx persistente: esgota retry e devolve erro, sem sucesso fingido
  let calls = 0;
  global.fetch = async () => { calls++; return { status: 503, text: async () => JSON.stringify({ errno: 500, msg: 'busy' }) }; };
  const down = await foxReport(2026, 1);
  assert.equal(down.ok, false); assert.equal(calls, 2); assert.match(down.error, /503/);
  // errno em HTTP 200 continua sem repetir
  calls = 0;
  global.fetch = async () => { calls++; return { status: 200, text: async () => JSON.stringify({ errno: 40257, msg: 'limite' }) }; };
  const errno = await foxReport(2026, 1);
  assert.equal(errno.ok, false); assert.equal(calls, 1);
  global.fetch = origFetch;
  delete process.env.FOX_TIMEOUT_MS; delete process.env.FOX_RETRIES;
});

test('data: offset sem limit respeita DATA_PAGE_MAX; agregado pagina meses', async () => {
  process.env.DATA_PAGE_MAX = '10';
  const days = [];
  for (let m = 1; m <= 3; m++) for (let d = 1; d <= 28; d++)
    days.push(`2026-0${m}-${String(d).padStart(2, '0')}`);
  const redis = {
    async zrange() { return days; },
    async mget(...keys) { return keys.map(() => row()); },
  };
  const data = loadData(redis);
  const off = await call(data, { offset: '0' });
  assert.equal(off.body.days.length, 10, 'offset sem limit contornava o teto');
  assert.equal(off.body.meta.limit, 10);
  assert.equal(off.body.meta.hasMore, true);
  const off2 = await call(data, { offset: '80' });
  assert.equal(off2.body.days.length, 4);
  assert.equal(off2.body.meta.hasMore, false);
  // sem parâmetros: limitado por omissão (N154-1); 84 dias cabem no
  // período/página por omissão, mas o limite vem declarado em meta
  const all = await call(data, {});
  assert.equal(all.body.days.length, 10); // teto DATA_PAGE_MAX=10 deste teste
  assert.equal(all.body.meta.limit, 10);
  assert.equal(all.body.meta.hasMore, true);
  // agregado: limit/offset aplicam-se aos meses, não são ignorados
  const agg = await call(data, { aggregate: 'month', limit: '2' });
  assert.equal(agg.body.months.length, 2);
  assert.equal(agg.body.meta.hasMore, true);
  const agg2 = await call(data, { aggregate: 'month', offset: '2' });
  assert.equal(agg2.body.months.length, 1);
  assert.equal(agg2.body.months[0].month, '2026-03');
  assert.equal(agg2.body.meta.hasMore, false);
  delete process.env.DATA_PAGE_MAX;
});
