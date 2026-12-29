// N150-fix5 (N172, opId único): a intenção de auditoria tinha chave
// determinística pela operação+estado alvo, por isso duas operações
// distintas legítimas sobre o mesmo alvo/estado colidiam na mesma
// intenção/entrada — a segunda mutação ficava sem rasto próprio ou
// consumia a intenção da primeira. Cada operação tem agora opId
// único; o retry da mesma operação continua idempotente e reparador.
// Sintético, Redis falso com injeção de falha na escrita da auditoria.
const test = require('node:test');
const assert = require('node:assert');

const kv = new Map(), zs = new Map();
let failAudit = false;
const fakeRedis = {
  get: async k => kv.get(k) ?? null,
  set: async (k, v, o) => {
    if (failAudit && k.startsWith('audit:')) { failAudit = false; throw new Error('infra'); }
    if (o && o.nx && kv.has(k)) return null;
    kv.set(k, v); return 'OK';
  },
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
const fatura = require('../api/fatura'), excedente = require('../api/excedente');
const { auditBegin, auditFinish, auditRepair } = require('../lib/audit');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };
const reset = () => { kv.clear(); zs.clear(); failAudit = false; };
const auditRows = () => [...kv.entries()]
  .filter(([k]) => k.startsWith('audit:') && k !== 'audit:log')
  .map(([k, v]) => ({ key: k.slice('audit:'.length), ...v }));
const byAction = a => auditRows().filter(e => e.action === a);
const pendings = () => [...kv.keys()].filter(k => k.startsWith('audit-pending:') && k !== 'audit-pending:log');
const FAT = { ini: '2026-01-01', fim: '2026-01-31', nf: 'F1', kwh: 100, en: 10, pot: 5, tax: 2, iva: 3, total: 20 };
const EXC = { nf: 'V1', data: '2026-02-01', lines: [{ ini: '2026-01-01', fim: '2026-01-31', kwh: 50, p: 0.1, v: 5 }], kwh: 50, total: 5 };

test('N172 opId: operações distintas sobre o mesmo alvo têm entradas distintas', async () => {
  reset();
  // ciclo update FAT→FAT2→FAT→FAT2: 3 updates distintos, mesmo estado alvo repetido
  const FAT2 = { ...FAT, en: 15, total: 25 }; // N153: update reconciliado
  for (const body of [FAT, FAT2, FAT, FAT2]) {
    const r = await call(fatura, { method: 'POST', body });
    assert.equal(r.statusCode, 200);
  }
  assert.equal(byAction('create').length, 1);
  assert.equal(byAction('update').length, 3); // antes: 2 (3.º update colidia com o 1.º)
  assert.equal(new Set(byAction('update').map(e => e.key)).size, 3);

  // delete → restore → delete: 2 deletes distintos sobre o mesmo ini
  for (const req of [
    { method: 'DELETE', query: { ini: FAT.ini } },
    { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } },
    { method: 'DELETE', query: { ini: FAT.ini } },
  ]) assert.equal((await call(fatura, req)).statusCode, 200);
  assert.equal(byAction('delete').length, 2); // antes: 1
  assert.equal(new Set(byAction('delete').map(e => e.key)).size, 2);
  assert.equal(byAction('restore').length, 1);
  assert.equal(pendings().length, 0);

  // excedente: mesmo ciclo delete/restore/delete
  reset();
  assert.equal((await call(excedente, { method: 'POST', body: EXC })).statusCode, 200);
  for (const req of [
    { method: 'DELETE', query: { nf: 'V1' } },
    { method: 'POST', query: { action: 'restore' }, body: { nf: 'V1' } },
    { method: 'DELETE', query: { nf: 'V1' } },
  ]) assert.equal((await call(excedente, req)).statusCode, 200);
  assert.equal(byAction('delete').length, 2);
  assert.equal(new Set(byAction('delete').map(e => e.key)).size, 2);
});

test('N172 opId: intenção pendente não é consumida por operação distinta; retry repara cada uma', async () => {
  reset();
  assert.equal((await call(fatura, { method: 'POST', body: FAT })).statusCode, 200);
  // 1.º delete: dados gravam, auditoria falha → intenção pendente
  failAudit = true;
  let r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.equal(r.statusCode, 500);
  assert.equal(pendings().length, 1);
  // restore distinto não consome nem apaga a intenção do delete
  r = await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } });
  assert.equal(r.statusCode, 200);
  assert.equal(pendings().length, 1);
  assert.equal(byAction('delete').length, 0);
  // 2.º delete distinto também falha na auditoria: duas intenções pendentes
  failAudit = true;
  r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.equal(r.statusCode, 500);
  assert.equal(pendings().length, 2); // antes: 1 (colisão na mesma chave)
  // retry idempotente repara as duas, uma entrada por operação
  r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.deepEqual([r.statusCode, r.body.already], [200, true]);
  assert.equal(byAction('delete').length, 2);
  assert.equal(new Set(byAction('delete').map(e => e.key)).size, 2);
  assert.equal(pendings().length, 0);
  // repetir outra vez não duplica
  r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.equal(byAction('delete').length, 2);
});

test('N172 opId: intenções concorrentes com o mesmo fingerprint não colidem', async () => {
  reset();
  const fp = JSON.stringify(FAT);
  const [a, b] = await Promise.all([
    auditBegin(fakeRedis, 'update', 'fatura', FAT.ini, fp),
    auditBegin(fakeRedis, 'update', 'fatura', FAT.ini, fp),
  ]);
  assert.notEqual(a.key, b.key); // antes: mesma chave determinística
  await Promise.all([auditFinish(fakeRedis, a), auditFinish(fakeRedis, b)]);
  assert.equal(byAction('update').length, 2); // antes: 1 entrada para 2 operações
  assert.equal(new Set(byAction('update').map(e => e.key)).size, 2);
  assert.equal(pendings().length, 0);
  // repair sem pendentes não audita nada; finish repetido não duplica
  assert.equal(await auditRepair(fakeRedis, 'update', 'fatura', fp), false);
  await auditFinish(fakeRedis, a);
  assert.equal(byAction('update').length, 2);
});

test('N172 opId: pendente legado fix4 repara; sem scan o índice chega', async () => {
  reset();
  const crypto = require('crypto');
  const fp = FAT.ini;
  const hash = crypto.createHash('sha256').update('delete|fatura|' + fp).digest('hex');
  kv.set('audit-pending:' + hash,
    { at: '2026-01-02T00:00:00.000Z', action: 'delete', entity: 'fatura', id: FAT.ini });
  assert.equal(await auditRepair(fakeRedis, 'delete', 'fatura', fp), true);
  assert.deepEqual(byAction('delete').map(e => e.key), ['op:' + hash]);
  assert.equal(pendings().length, 0);
  assert.equal(await auditRepair(fakeRedis, 'delete', 'fatura', fp), false);

  // store sem scan: intenção nova encontra-se pelo índice de pendentes
  reset();
  const { scan, ...noScan } = fakeRedis;
  const pend = await auditBegin(noScan, 'delete', 'fatura', FAT.ini, fp);
  assert.equal(await auditRepair(noScan, 'delete', 'fatura', fp), true);
  assert.equal(byAction('delete').length, 1);
  assert.equal(byAction('delete')[0].key, 'op:' + pend.opId);
  assert.equal(pendings().length, 0);
});
