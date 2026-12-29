// N150/A5: GET sem writes, migração versionada, soft-delete/restore,
// export/import round-trip, auditoria (sintético, Redis falso).
const test = require('node:test');
const assert = require('node:assert');
const { buildExport, verifyExport } = require('../lib/backup');

const kv = new Map(), zs = new Map(); let writes = 0;
const fakeRedis = {
  get: async k => kv.get(k) ?? null,
  set: async (k, v) => { writes++; kv.set(k, v); },
  del: async k => { writes++; kv.delete(k); },
  mget: async (...ks) => ks.map(k => kv.get(k) ?? null),
  zadd: async (k, { member }) => { writes++; (zs.get(k) || zs.set(k, new Set()).get(k)).add(member); },
  zrem: async (k, m) => { writes++; zs.get(k)?.delete(m); },
  zrange: async k => [...(zs.get(k) || [])].sort(),
};
require.cache[require.resolve('../lib/db')] = { exports: { authOk: async () => true, redis: () => fakeRedis } };
const fatura = require('../api/fatura'), excedente = require('../api/excedente'), backup = require('../api/backup');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };
const FAT = { ini: '2026-01-01', fim: '2026-01-31', nf: 'A1', kwh: 100, en: 10, pot: 5, tax: 1, iva: 2, total: 18 };
const auditLog = () => [...kv.entries()].filter(([k]) => k.startsWith('audit:') && k !== 'audit:log').map(([, v]) => v);

test('GET repetido não escreve; manual fica pendente, não apagado', async () => {
  kv.set('fatura:2025-01-01', { ini: '2025-01-01', fim: '2025-01-31', manual: true, total: 1, kwh: 1 });
  zs.set('faturas', new Set(['2025-01-01']));
  const before = writes;
  for (let i = 0; i < 3; i++) {
    const r = await call(fatura, { method: 'GET' });
    assert.equal(r.body.faturas.length, 0); assert.equal(r.body.pendingManual, 1);
  }
  assert.equal(writes, before); // GET fatura: zero escritas
  // N150-fix: export sob locks das escritas (snapshot consistente) —
  // só chaves lock:* são escritas, dados intactos.
  const dataBefore = JSON.stringify([...kv.entries()].filter(([k]) => !k.startsWith('lock:')).sort());
  const b = await call(backup, { method: 'GET' });
  assert.equal(b.statusCode, 200); assert.equal(verifyExport(b.body), null);
  assert.equal(JSON.stringify([...kv.entries()].filter(([k]) => !k.startsWith('lock:')).sort()), dataBefore);
});

test('migração versionada/idempotente e interrompida/repetida', async () => {
  let r = await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  assert.deepEqual([r.body.status, r.body.migrated], ['migrated', 1]);
  assert.ok(kv.get('fatura:2025-01-01').deletedAt); // soft, recuperável
  r = await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  assert.deepEqual([r.body.status, r.body.migrated], ['same', 0]);
  // interrupção simulada: sem marcador, manual já arquivado + outro por arquivar
  kv.delete('migration:fatura-manual-v1');
  kv.set('fatura:2025-02-01', { ini: '2025-02-01', fim: '2025-02-28', manual: true, total: 1, kwh: 1 });
  zs.get('faturas').add('2025-02-01');
  r = await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  assert.equal(r.body.migrated, 1);
  assert.equal(kv.get('migration:fatura-manual-v1').count, 2);
});

test('apagar/restaurar fatura e excedente, idempotente, com auditoria', async () => {
  let r = await call(fatura, { method: 'POST', body: FAT });
  assert.equal(r.body.status, 'added');
  r = await call(fatura, { method: 'POST', body: FAT });
  assert.equal(r.body.status, 'same');
  const auditsBefore = auditLog().length;
  r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.deepEqual([r.body.deleted, r.body.recoverable], [true, true]);
  r = await call(fatura, { method: 'GET' }); assert.equal(r.body.faturas.length, 0);
  r = await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  assert.equal(r.body.already, true);
  r = await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } });
  assert.equal(r.body.status, 'restored');
  r = await call(fatura, { method: 'GET' }); assert.equal(r.body.faturas.length, 1);
  const acts = auditLog().slice(auditsBefore).map(a => a.action);
  assert.deepEqual(acts.sort(), ['delete', 'restore']); // same/already não auditam

  const EXC = { nf: 'X1', data: '2026-02-01', lines: [{ ini: '2026-01-01', fim: '2026-01-31', kwh: 10, p: 0.1, v: 1 }] };
  assert.equal((await call(excedente, { method: 'POST', body: EXC })).body.status, 'added');
  assert.equal((await call(excedente, { method: 'DELETE', query: { nf: 'X1' } })).body.recoverable, true);
  assert.equal((await call(excedente, { method: 'GET' })).body.excedentes.length, 0);
  assert.equal((await call(excedente, { method: 'POST', query: { action: 'restore' }, body: { nf: 'X1' } })).body.status, 'restored');
  assert.equal((await call(excedente, { method: 'GET' })).body.excedentes.length, 1);
});

test('export/import round-trip, checksum e conflito sem escrita parcial', async () => {
  const exp = (await call(backup, { method: 'GET' })).body;
  assert.equal(exp.schema, 'solar-backup'); assert.ok(exp.checksum);
  assert.ok(exp.data.faturas.some(f => f.deletedAt)); // apagados incluídos
  let r = await call(backup, { method: 'POST', body: exp });
  assert.deepEqual([r.body.status, r.body.imported], ['same', 0]); // idempotente
  const bad = JSON.parse(JSON.stringify(exp)); bad.data.faturas[0].total = 999;
  r = await call(backup, { method: 'POST', body: bad });
  assert.equal(r.statusCode, 400); // checksum
  const conflict = buildExport({ ...exp.data, faturas: exp.data.faturas.map(f =>
    f.ini === FAT.ini ? { ...f, total: 999 } : f) });
  const before = kv.get('fatura:' + FAT.ini).total;
  r = await call(backup, { method: 'POST', body: conflict });
  assert.equal(r.statusCode, 409);
  assert.equal(kv.get('fatura:' + FAT.ini).total, before); // nada escrito
  // round-trip para store vazio: apagar tudo e reimportar
  const snapshot = new Map(kv), zsnapshot = new Map([...zs].map(([k, v]) => [k, new Set(v)]));
  kv.clear(); zs.clear();
  r = await call(backup, { method: 'POST', body: exp });
  assert.equal(r.body.status, 'imported'); assert.ok(r.body.imported >= 3);
  assert.equal((await call(fatura, { method: 'GET' })).body.faturas.length, 1);
  kv.clear(); zs.clear();
  for (const [k, v] of snapshot) kv.set(k, v);
  for (const [k, v] of zsnapshot) zs.set(k, v);
});
