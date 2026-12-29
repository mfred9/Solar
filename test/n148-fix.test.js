// N148 CORRIGIR (N164/N165): Fox com opcionais e excedente invertido (sintético).
const test = require('node:test');
const assert = require('node:assert');
const { validFoxPeriod, todayLisbon } = require('../lib/dates');
const Fatura = require('../fatura');

// Redis falso + auth aberta + Fox externa contada, injetados antes dos handlers.
const kv = new Map(), zs = new Map();
const fakeRedis = {
  get: async k => kv.get(k) ?? null,
  set: async (k, v) => { kv.set(k, v); },
  del: async k => { kv.delete(k); },
  mget: async (...ks) => ks.map(k => kv.get(k) ?? null),
  zadd: async (k, { member }) => { (zs.get(k) || zs.set(k, new Set()).get(k)).add(member); },
  zrem: async (k, m) => { zs.get(k)?.delete(m); },
  zrange: async k => [...(zs.get(k) || [])].sort(),
};
let foxCalls = 0;
require.cache[require.resolve('../lib/db')] = { exports: { authOk: async () => true, redis: () => fakeRedis } };
require.cache[require.resolve('../lib/fox')] = { exports: { foxReport: async () => { foxCalls++; return { ok: true, data: {} }; } } };
const fox = require('../api/fox'), excedente = require('../api/excedente');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };

test('N164 validFoxPeriod: opcionais coerentes, futuro integral rejeitado, passado/corrente legítimos', () => {
  const today = '2026-06-15';
  assert.equal(validFoxPeriod(2027, undefined, undefined, today), false); // só ano futuro
  assert.equal(validFoxPeriod(2026, 7, undefined, today), false);        // ano+mês futuro
  assert.equal(validFoxPeriod(2027, 1, undefined, today), false);
  assert.equal(validFoxPeriod(2026, 13, undefined, today), false);       // mês inválido
  assert.equal(validFoxPeriod(2026, 0, undefined, today), false);
  assert.equal(validFoxPeriod(2026, undefined, 5, today), false);        // dia sem mês
  assert.equal(validFoxPeriod(2026, 2, 29, today), false);
  assert.equal(validFoxPeriod(2014, undefined, undefined, today), false);
  assert.equal(validFoxPeriod(2025, undefined, undefined, today), true); // só ano passado
  assert.equal(validFoxPeriod(2025, 6, undefined, today), true);         // ano+mês passado
  assert.equal(validFoxPeriod(2026, undefined, undefined, today), true); // ano corrente
  assert.equal(validFoxPeriod(2026, 6, undefined, today), true);         // mês corrente
  assert.equal(validFoxPeriod(2026, 6, 15, today), true);
  assert.equal(validFoxPeriod(2026, 6, 16, today), false);               // dia futuro
  assert.equal(validFoxPeriod(2024, 2, 29, today), true);
});

test('N164 API Fox: futuro/inválido 400 sem chamar externo; passado/corrente chamam', async () => {
  const [y, m] = todayLisbon().split('-').map(Number);
  for (const q of [{ year: String(y + 1) }, { year: String(y + 1), month: '1' },
                   { year: String(y), month: '13' }, { year: String(y), day: '5' }]) {
    const before = foxCalls;
    const r = await call(fox, { method: 'GET', query: q });
    assert.equal(r.statusCode, 400, JSON.stringify(q));
    assert.match(r.body.error, /year:/);
    assert.equal(foxCalls, before, 'externo não chamado');
  }
  for (const q of [{ year: String(y - 1) }, { year: String(y - 1), month: '6' },
                   { year: String(y) }, { year: String(y), month: String(m) }]) {
    const r = await call(fox, { method: 'GET', query: q });
    assert.equal(r.statusCode, 200, JSON.stringify(q));
  }
});

test('N165 parser excedente: invertido ignorado com aviso, sem ordenar; válido intacto', () => {
  const head = 'Fatura FT A1/1 de 01/02/2026\n';
  const inv = Fatura.parseExcedente(head + 'Excedente 2026-01-31 2026-01-01 10,00 0,03 € 0,30 €');
  assert.equal(inv.lines.length, 0);
  assert.ok(inv.avisos.some(a => /período invertido: 2026-01-31 a 2026-01-01/.test(a)));
  const ok = Fatura.parseExcedente(head + 'Excedente 2026-01-01 2026-01-31 10,00 0,03 € 0,30 €');
  assert.deepEqual(ok.lines, [{ ini: '2026-01-01', fim: '2026-01-31', kwh: 10, p: 0.03, v: 0.3 }]);
});

test('N165 API excedente: invertido 400 sem gravar; válido grava e repetir não duplica', async () => {
  const base = { nf: 'FT 7', data: '2026-02-01' };
  let r = await call(excedente, { method: 'POST', body: { ...base,
    lines: [{ ini: '2026-01-31', fim: '2026-01-01', kwh: 10, p: 0.03, v: 0.3 }] } });
  assert.equal(r.statusCode, 400);
  assert.match(r.body.error, /ini: 2026-01-31, fim: 2026-01-01/);
  assert.equal(kv.size, 0);
  const valid = { ...base, lines: [{ ini: '2026-01-01', fim: '2026-01-31', kwh: 10, p: 0.03, v: 0.3 }] };
  r = await call(excedente, { method: 'POST', body: valid });
  assert.equal(r.statusCode, 200); assert.equal(r.body.status, 'added');
  r = await call(excedente, { method: 'POST', body: valid });
  assert.equal(r.body.status, 'same'); assert.equal([...kv.keys()].filter(k => k.startsWith('fatura:') || k.startsWith('excedente:')).length, 1); // + auditoria N150
});
