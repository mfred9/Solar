// N150-fix4 (N172 parcial, retry reparador): falha de infraestrutura a
// meio de escrita de dados + auditoria devolve 500 visível, mas a
// repetição idempotente tem de reparar a auditoria em falta — mutação
// sem rasto não pode ficar consolidada pelo retry «same/already».
// Sintético, Redis falso com injeção de falha na escrita da auditoria.
const test = require('node:test');
const assert = require('node:assert');
const { buildExport } = require('../lib/backup');

const kv = new Map(), zs = new Map();
let failAudit = false, failPendingDel = false;
const fakeRedis = {
  get: async k => kv.get(k) ?? null,
  set: async (k, v, o) => {
    if (failAudit && k.startsWith('audit:')) { failAudit = false; throw new Error('infra'); }
    if (o && o.nx && kv.has(k)) return null;
    kv.set(k, v); return 'OK';
  },
  del: async k => {
    if (failPendingDel && k.startsWith('audit-pending:')) { failPendingDel = false; throw new Error('infra'); }
    return kv.delete(k);
  },
  mget: async (...ks) => ks.map(k => kv.get(k) ?? null),
  zadd: async (k, { member }) => { (zs.get(k) || zs.set(k, new Set()).get(k)).add(member); },
  zrem: async (k, m) => zs.get(k)?.delete(m),
  zrange: async k => [...(zs.get(k) || [])].sort(),
  scan: async (cursor, { match }) => ['0',
    [...kv.keys()].filter(k => k.startsWith(match.replace('*', '')))],
  pipeline: () => { const ops = []; const p = {
    set: (k, v) => { ops.push(() => kv.set(k, v)); return p; },
    zadd: (k, { member }) => { ops.push(() => fakeRedis.zadd(k, { member })); return p; },
    exec: async () => { for (const op of ops) await op(); },
  }; return p; },
};
require.cache[require.resolve('../lib/db')] = { exports: {
  authOk: async () => true, redis: () => fakeRedis } };
const fatura = require('../api/fatura'), excedente = require('../api/excedente'),
  backup = require('../api/backup'), upload = require('../api/upload');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };
const reset = () => { kv.clear(); zs.clear(); failAudit = false; failPendingDel = false; };
const auditEntries = () => [...kv.entries()]
  .filter(([k]) => k.startsWith('audit:') && k !== 'audit:log').map(([, v]) => v);
const FAT = { ini: '2026-01-01', fim: '2026-01-31', nf: 'F1', kwh: 100, en: 10, pot: 5, tax: 2, iva: 3, total: 20 };
const EXC = { nf: 'V1', data: '2026-02-01', lines: [{ ini: '2026-01-01', fim: '2026-01-31', kwh: 50, p: 0.1, v: 5 }], kwh: 50, total: 5 };

test('N172 retry: fatura create/update/delete/restore reparam auditoria', async () => {
  reset();
  failAudit = true; // dados gravam, auditoria falha: 500 visível
  let r = await call(fatura, { method: 'POST', body: FAT });
  assert.equal(r.statusCode, 500);
  assert.ok(kv.has('fatura:2026-01-01')); // mutação aconteceu
  assert.equal(auditEntries().length, 0); // sem rasto (antes da correção)
  r = await call(fatura, { method: 'POST', body: FAT }); // retry idempotente
  assert.deepEqual([r.statusCode, r.body.status], [200, 'same']);
  assert.deepEqual(auditEntries().map(e => [e.action, e.entity, e.id]),
    [['create', 'fatura', '2026-01-01']]); // reparado, uma só vez
  r = await call(fatura, { method: 'POST', body: FAT });
  assert.equal(auditEntries().length, 1); // sem duplicar

  const FAT2 = { ...FAT, en: 15, total: 25 }; // N153: update reconciliado
  failAudit = true;
  r = await call(fatura, { method: 'POST', body: FAT2 });
  assert.equal(r.statusCode, 500);
  r = await call(fatura, { method: 'POST', body: FAT2 });
  assert.equal(r.body.status, 'same');
  assert.deepEqual(auditEntries().map(e => e.action).sort(), ['create', 'update']);

  failAudit = true;
  r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.equal(r.statusCode, 500);
  assert.ok(kv.get('fatura:2026-01-01').deletedAt);
  r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.deepEqual([r.statusCode, r.body.already], [200, true]);
  assert.equal(auditEntries().filter(e => e.action === 'delete').length, 1);

  failAudit = true;
  r = await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } });
  assert.equal(r.statusCode, 500);
  assert.equal(kv.get('fatura:2026-01-01').deletedAt, undefined);
  r = await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } });
  assert.equal(r.body.status, 'same');
  assert.equal(auditEntries().filter(e => e.action === 'restore').length, 1);
  r = await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } });
  assert.equal(auditEntries().length, 4); // create+update+delete+restore, sem duplicados
});

test('N172 retry: excedente create/delete/restore reparam auditoria', async () => {
  reset();
  failAudit = true;
  let r = await call(excedente, { method: 'POST', body: EXC });
  assert.equal(r.statusCode, 500);
  assert.ok(kv.has('excedente:V1'));
  r = await call(excedente, { method: 'POST', body: EXC });
  assert.equal(r.body.status, 'same');
  assert.deepEqual(auditEntries().map(e => [e.action, e.entity, e.id]),
    [['create', 'excedente', 'V1']]);

  failAudit = true;
  r = await call(excedente, { method: 'DELETE', query: { nf: 'V1' } });
  assert.equal(r.statusCode, 500);
  r = await call(excedente, { method: 'DELETE', query: { nf: 'V1' } });
  assert.equal(r.body.already, true);
  assert.equal(auditEntries().filter(e => e.action === 'delete').length, 1);

  failAudit = true;
  r = await call(excedente, { method: 'POST', query: { action: 'restore' }, body: { nf: 'V1' } });
  assert.equal(r.statusCode, 500);
  r = await call(excedente, { method: 'POST', query: { action: 'restore' }, body: { nf: 'V1' } });
  assert.equal(r.body.status, 'same');
  assert.equal(auditEntries().filter(e => e.action === 'restore').length, 1);
  assert.equal(auditEntries().length, 3);
});

test('N172 retry: migração e import reparam auditoria', async () => {
  reset();
  kv.set('fatura:2025-01-01', { ini: '2025-01-01', fim: '2025-01-31', manual: true, kwh: 10, total: 5 });
  zs.set('faturas', new Set(['2025-01-01']));
  failAudit = true;
  let r = await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  assert.equal(r.statusCode, 500);
  assert.ok(kv.get('fatura:2025-01-01').deletedAt); // arquivado
  r = await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  assert.equal(r.body.status, 'same');
  assert.deepEqual(auditEntries().map(e => [e.action, e.id]), [['migrate', 'manual-v1:1']]);
  r = await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  assert.equal(auditEntries().length, 1);

  reset();
  const body = buildExport({ faturas: [FAT], excedentes: [], eredesDays: [], audit: [] });
  failAudit = true;
  r = await call(backup, { method: 'POST', body });
  assert.equal(r.statusCode, 500);
  assert.ok(kv.has('fatura:2026-01-01')); // import gravou dados
  assert.equal(auditEntries().length, 0);
  r = await call(backup, { method: 'POST', body }); // retry do mesmo ficheiro
  assert.equal(r.body.status, 'same');
  assert.deepEqual(auditEntries().map(e => [e.action, e.entity, e.id]),
    [['import', 'backup', '1']]); // reparado com a contagem original
  r = await call(backup, { method: 'POST', body });
  assert.equal(auditEntries().length, 1); // sem duplicar
});

test('N172 retry: upload E-Redes auditado e reparado; falha ao limpar pendente não duplica', async () => {
  reset();
  const day = { date: '2026-01-01', c: Array(96).fill(0.1), i: Array(96).fill(0), s: 'R' };
  failAudit = true;
  let r = await call(upload, { method: 'POST', body: { days: [day] } });
  assert.equal(r.statusCode, 500);
  assert.ok(kv.has('eredes:day:2026-01-01'));
  r = await call(upload, { method: 'POST', body: { days: [day] } });
  assert.deepEqual([r.statusCode, r.body.same], [200, 1]);
  assert.deepEqual(auditEntries().map(e => [e.action, e.entity, e.id]),
    [['upload', 'eredes', '1']]);
  r = await call(upload, { method: 'POST', body: { days: [day] } });
  assert.equal(auditEntries().length, 1);

  // auditoria gravada mas limpeza do pendente falha: retry não duplica
  reset();
  failPendingDel = true;
  r = await call(fatura, { method: 'POST', body: FAT });
  assert.equal(r.statusCode, 500);
  assert.equal(auditEntries().length, 1); // rasto existe
  r = await call(fatura, { method: 'POST', body: FAT });
  assert.equal(r.body.status, 'same');
  assert.equal(auditEntries().length, 1); // reparação idempotente, sem 2ª entrada
  assert.equal([...kv.keys()].filter(k => k.startsWith('audit-pending:')).length, 0);
});
