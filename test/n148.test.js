// N148/A3: validação real de datas e períodos (sintético, Redis falso).
const test = require('node:test');
const assert = require('node:assert');
const { validDate, validPeriod, todayLisbon, isFuture, validYmd } = require('../lib/dates');
const { parseEredes } = require('../eredes');
const Fatura = require('../fatura');

// Redis falso + auth aberta, injetados antes de carregar os handlers.
const kv = new Map(), zs = new Map();
const fakeRedis = {
  get: async k => kv.get(k) ?? null,
  set: async (k, v) => { kv.set(k, v); },
  del: async k => { kv.delete(k); },
  mget: async (...ks) => ks.map(k => kv.get(k) ?? null),
  zadd: async (k, { member }) => { (zs.get(k) || zs.set(k, new Set()).get(k)).add(member); },
  zrem: async (k, m) => { zs.get(k)?.delete(m); },
  zrange: async k => [...(zs.get(k) || [])].sort(),
  pipeline: () => { const ops = []; const p = { set: (k, v) => (ops.push(() => fakeRedis.set(k, v)), p),
    zadd: (k, x) => (ops.push(() => fakeRedis.zadd(k, x)), p), exec: async () => { for (const o of ops) await o(); } }; return p; },
};
require.cache[require.resolve('../lib/db')] = { exports: { authOk: async () => true, redis: () => fakeRedis } };
const fatura = require('../api/fatura'), excedente = require('../api/excedente'),
      upload = require('../api/upload'), fox = require('../api/fox'), solar = require('../api/solar');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };

test('round-trip: bissexto válido; 29/31 fev, mês 00/13, dia 00 e formato inválidos', () => {
  assert.equal(validDate('2024-02-29'), true);
  for (const v of ['2026-02-29', '2026-02-31', '2026-04-31', '2026-00-10', '2026-13-01',
                   '2026-01-00', '2026-1-01', '01/01/2026', '', null, 20260101])
    assert.equal(validDate(v), false, String(v));
  assert.equal(validYmd(2024, 2, 29), true);
  assert.equal(validYmd(2026, 2, 29), false);
  assert.equal(validYmd(2026, 13, 1), false);
  assert.equal(validYmd(2026, undefined, 1), false);
});

test('período: ini<=fim e duração máxima com fronteira exata', () => {
  assert.equal(validPeriod('2026-01-10', '2026-01-10', 400), true);
  assert.equal(validPeriod('2026-01-10', '2026-01-09', 400), false);
  assert.equal(validPeriod('2025-01-01', '2026-02-04', 400), true);  // 400 dias
  assert.equal(validPeriod('2025-01-01', '2026-02-05', 400), false); // 401 dias
});

test('hoje Europe/Lisbon e futuro, incluindo DST', () => {
  assert.equal(todayLisbon(new Date('2026-10-24T23:30:00Z')), '2026-10-25'); // fim do horário de verão
  assert.equal(todayLisbon(new Date('2026-03-29T00:30:00Z')), '2026-03-29'); // início do horário de verão
  assert.equal(isFuture('2999-01-01'), true);
  assert.equal(isFuture('2020-01-01'), false);
});

test('API fatura/excedente: impossível não grava; válido grava e repetir não duplica', async () => {
  const base = { kwh: 1, en: 1, pot: 1, tax: 0, iva: 0, total: 2, nf: 'FT 1' };
  let r = await call(fatura, { method: 'POST', body: { ...base, ini: '2026-02-29', fim: '2026-03-31' } });
  assert.equal(r.statusCode, 400); assert.match(r.body.error, /ini: 2026-02-29/);
  assert.equal(kv.size, 0);
  r = await call(fatura, { method: 'POST', body: { ...base, ini: '2024-02-01', fim: '2024-02-29' } });
  assert.equal(r.statusCode, 200); assert.equal(r.body.status, 'added');
  r = await call(fatura, { method: 'POST', body: { ...base, ini: '2024-02-01', fim: '2024-02-29' } });
  assert.equal(r.body.status, 'same'); assert.equal([...kv.keys()].filter(k => k.startsWith('fatura:') || k.startsWith('excedente:')).length, 1); // + auditoria N150
  r = await call(fatura, { method: 'POST', body: { ...base, ini: '2026-03-01', fim: '2026-02-01' } });
  assert.equal(r.statusCode, 400);
  const exc = { nf: 'FT 9', data: '2026-02-31', lines: [{ ini: '2026-01-01', fim: '2026-01-31', kwh: 1, p: 0.1, v: 0.1 }] };
  r = await call(excedente, { method: 'POST', body: exc });
  assert.equal(r.statusCode, 400); assert.match(r.body.error, /data: 2026-02-31/);
  r = await call(excedente, { method: 'POST', body: { ...exc, data: '2026-02-01',
    lines: [{ ini: '2026-02-01', fim: '2026-01-01', kwh: 1, p: 0.1, v: 0.1 }] } });
  assert.equal(r.statusCode, 400);
  assert.equal([...kv.keys()].filter(k => k.startsWith('excedente:')).length, 0);
});

test('API upload/fox/solar: impossível e futuro rejeitados sem gravar nem chamar externo', async () => {
  const day = d => ({ date: d, c: Array(96).fill(0.1), i: Array(96).fill(0), s: 'R' });
  let r = await call(upload, { method: 'POST', body: { days: [day('2026-02-29'), day('2999-01-01'), day('2024-02-29')] } });
  assert.equal(r.statusCode, 200); assert.equal(r.body.added, 1);
  assert.equal(r.body.rejected.length, 2);
  assert.match(r.body.rejected[0].reason, /data inválida/);
  assert.match(r.body.rejected[1].reason, /data futura/);
  r = await call(fox, { method: 'GET', query: { year: '2026', month: '2', day: '29' } });
  assert.equal(r.statusCode, 400);
  r = await call(fox, { method: 'GET', query: { year: '2999' } });
  assert.equal(r.statusCode, 400);
  r = await call(solar, { method: 'GET', query: { action: 'day', date: '2026-13-01' } });
  assert.equal(r.statusCode, 400); assert.match(r.body.error, /2026-13-01/);
  r = await call(solar, { method: 'GET', query: { action: 'day', date: '2999-01-01' } });
  assert.equal(r.statusCode, 400);
});

test('parsers: E-Redes sem rolamento; fatura/excedente marcam inválido; daysBetween seguro', () => {
  const head = ['Data', 'Hora', 'Consumo medido', 'Estado', 'Injeção na rede medida', 'Estado'];
  assert.throws(() => parseEredes([head, ['2026/02/29', '00:15', 1, 'Real', 0, 'Real']]), /Data\/hora inválida/);
  assert.throws(() => parseEredes([head, ['2026/01/01', '25:15', 1, 'Real', 0, 'Real']]), /Data\/hora inválida/);
  const f = Fatura.parseFatura('Período de faturação: 29 de fevereiro a 31 de março 2026');
  assert.equal(f.ini, ''); assert.ok(f.avisos.some(a => /Período inválido/.test(a)));
  const x = Fatura.parseExcedente('Fatura FT A1/1 de 31/02/2026\nExcedente 2026-02-29 2026-03-31 10,00 0,03 € 0,30 €');
  assert.equal(x.data, ''); assert.equal(x.lines.length, 0);
  assert.ok(x.avisos.some(a => /Data inválida/.test(a)));
  assert.deepEqual(Fatura.daysBetween('2026-02-31', '2026-03-31'), []);
  assert.deepEqual(Fatura.daysBetween('2024-02-28', '2024-03-01'), ['2024-02-28', '2024-02-29', '2024-03-01']);
});
