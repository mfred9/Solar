// N150-fix3 (N172 parcial, mutação): auditoria separada sem perda nem
// mutação silenciosa — fusão por chave explícita, instante canónico,
// export de integridade (órfãs incluídas, membro sem valor falha
// fechado). Sintético, Redis falso com NX e scan.
const test = require('node:test');
const assert = require('node:assert');
const { buildExport } = require('../lib/backup');

const kv = new Map(), zs = new Map();
const fakeRedis = {
  get: async k => kv.get(k) ?? null,
  set: async (k, v, o) => { if (o && o.nx && kv.has(k)) return null; kv.set(k, v); return 'OK'; },
  del: async k => kv.delete(k),
  mget: async (...ks) => ks.map(k => kv.get(k) ?? null),
  zadd: async (k, { member }) => { (zs.get(k) || zs.set(k, new Set()).get(k)).add(member); },
  zrem: async (k, m) => zs.get(k)?.delete(m),
  zrange: async k => [...(zs.get(k) || [])].sort(),
  scan: async (cursor, { match }) => ['0',
    [...kv.keys()].filter(k => k.startsWith(match.replace('*', '')))],
};
require.cache[require.resolve('../lib/db')] = { exports: {
  authOk: async () => true, redis: () => fakeRedis } };
const fatura = require('../api/fatura'), backup = require('../api/backup');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };
const reset = () => { kv.clear(); zs.clear(); };
const imp = audit => call(backup, { method: 'POST', body: buildExport(
  { faturas: [], excedentes: [], eredesDays: [], audit }) });
const CORE = { at: '2026-01-01T00:00:00.000Z', action: 'delete', entity: 'fatura', id: '2025-01-01' };

test('N172 mutação: chave explícita distinta com mesmo núcleo não é suprimida', async () => {
  reset();
  kv.set('audit:k-a', { ...CORE }); zs.set('audit:log', new Set(['k-a']));
  // entrada distinta (outra chave) com o mesmo núcleo: funde, não some
  let r = await imp([{ key: 'k-b', ...CORE }]);
  assert.deepEqual([r.body.status, r.body.auditImported], ['imported', 1]);
  assert.deepEqual(kv.get('audit:k-b'), { ...CORE, imported: true });
  assert.deepEqual(kv.get('audit:k-a'), CORE); // existente intacta, sem marca
  // repetição idempotente por chave
  r = await imp([{ key: 'k-b', ...CORE }]);
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]);
  // backup antigo sem chave continua a deduplicar por conteúdo
  r = await imp([{ ...CORE }]);
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]);
});

test('N172 mutação: instante canónico não duplica o mesmo facto', async () => {
  reset();
  kv.set('audit:k-a', { ...CORE }); zs.set('audit:log', new Set(['k-a']));
  // mesmo facto, formato variante e sem chave: mesmo núcleo, no-op
  let r = await imp([{ ...CORE, at: '2026-01-01T01:00:00+01:00' }]);
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]);
  // com chave explícita grava já canónico; reimport noutro formato é same
  r = await imp([{ key: 'k-c', ...CORE, at: '2026-01-01T00:00:00Z' }]);
  assert.equal(r.body.auditImported, 1);
  assert.equal(kv.get('audit:k-c').at, '2026-01-01T00:00:00.000Z');
  r = await imp([{ key: 'k-c', ...CORE, at: '2026-01-01T01:00:00+01:00' }]);
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]); // sem falso conflito
});

test('N172 mutação: export inclui órfã e falha fechado com membro sem valor', async () => {
  reset();
  await call(fatura, { method: 'POST', body: { ini: '2026-01-01', fim: '2026-01-31',
    nf: 'A1', kwh: 100, en: 10, pot: 5, tax: 1, iva: 2, total: 18 } });
  // órfã fora do índice: incluída no export, não escondida
  kv.set('audit:k-orfa', { at: '2026-01-02T00:00:00.000Z', action: 'create', entity: 'fatura', id: '2026-01-01' });
  let exp = await call(backup, { method: 'GET' });
  assert.equal(exp.statusCode, 200);
  assert.ok(exp.body.data.audit.some(e => e.key === 'k-orfa'));
  // import desse export repara o índice da órfã, sem duplicar
  let r = await call(backup, { method: 'POST', body: exp.body });
  assert.equal(r.body.auditImported, 1);
  assert.ok(zs.get('audit:log').has('k-orfa'));
  r = await call(backup, { method: 'POST', body: exp.body });
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]);

  // membro do índice sem valor: export falha fechado, não omite
  zs.get('audit:log').add('k-perdida');
  exp = await call(backup, { method: 'GET' });
  assert.equal(exp.statusCode, 500);
  assert.equal(exp.body.data, undefined);
  // import que contém a entrada em falta repara-a; export volta a 200
  r = await imp([{ key: 'k-perdida', at: '2026-01-03T00:00:00.000Z',
    action: 'restore', entity: 'fatura', id: '2026-01-01' }]);
  assert.equal(r.body.auditImported, 1);
  exp = await call(backup, { method: 'GET' });
  assert.equal(exp.statusCode, 200);
  assert.ok(exp.body.data.audit.some(e => e.key === 'k-perdida'));
});
