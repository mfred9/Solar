// N150-fix2 (N172/N173 parciais): auditoria separada/append-only com
// proveniência e reparação de órfãs; manual arquivado visível e
// restaurável sem ciclo de migração (sintético, Redis falso com NX).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { buildExport } = require('../lib/backup');
const { putAuditEntry } = require('../lib/audit');

const kv = new Map(), zs = new Map();
let auth = true;
const fakeRedis = {
  get: async k => kv.get(k) ?? null,
  set: async (k, v, o) => { if (o && o.nx && kv.has(k)) return null; kv.set(k, v); return 'OK'; },
  del: async k => kv.delete(k),
  mget: async (...ks) => ks.map(k => kv.get(k) ?? null),
  zadd: async (k, { member }) => { (zs.get(k) || zs.set(k, new Set()).get(k)).add(member); },
  zrem: async (k, m) => zs.get(k)?.delete(m),
  zrange: async k => [...(zs.get(k) || [])].sort(),
};
require.cache[require.resolve('../lib/db')] = { exports: {
  authOk: async (req, res) => { if (auth) return true; res.status(401).json({ error: 'sem sessão' }); return false; },
  redis: () => fakeRedis,
} };
const fatura = require('../api/fatura'), backup = require('../api/backup');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };
const reset = () => { kv.clear(); zs.clear(); auth = true; };
const FAT = { ini: '2026-01-01', fim: '2026-01-31', nf: 'A1', kwh: 100, en: 10, pot: 5, tax: 1, iva: 2, total: 18 };
const auditEntries = () => [...kv.entries()].filter(([k]) => k.startsWith('audit:') && k !== 'audit:log').map(([, v]) => v);

test('N172 parcial: import não falsifica auditoria local; proveniência e futuro', async () => {
  reset();
  await call(fatura, { method: 'POST', body: FAT }); // entrada local create
  const local = auditEntries().find(e => e.action === 'create');
  assert.equal(local.imported, undefined); // local sem marca

  // ficheiro apresenta histórico como se fosse local: fica marcado imported
  const history = [{ key: 'hist-1', at: '2026-01-01T00:00:00.000Z', action: 'delete', entity: 'fatura', id: '2025-01-01' }];
  let r = await call(backup, { method: 'POST', body: buildExport(
    { faturas: [], excedentes: [], eredesDays: [], audit: history }) });
  assert.equal(r.body.auditImported, 1);
  assert.equal(kv.get('audit:hist-1').imported, true); // nunca passa por local

  // export preserva a marca; reimport do próprio backup continua same
  const exp = (await call(backup, { method: 'GET' })).body;
  assert.equal(exp.data.audit.find(e => e.key === 'hist-1').imported, true);
  assert.equal(exp.data.audit.find(e => e.action === 'create').imported, undefined);
  r = await call(backup, { method: 'POST', body: exp });
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]);

  // instante futuro: falsificação da linha do tempo, 400 sem escrever
  const before = auditEntries().length;
  r = await call(backup, { method: 'POST', body: buildExport({ faturas: [], excedentes: [], eredesDays: [],
    audit: [{ key: 'futuro-1', at: '2999-01-01T00:00:00.000Z', action: 'create', entity: 'backup', id: '99' }] }) });
  assert.equal(r.statusCode, 400);
  assert.equal(kv.has('audit:futuro-1'), false);
  assert.equal(auditEntries().length, before);

  // chave local existente com núcleo diferente: conflito, intacta
  const localKey = [...kv.keys()].find(k => k.startsWith('audit:') && kv.get(k).action === 'create');
  r = await call(backup, { method: 'POST', body: buildExport({ faturas: [], excedentes: [], eredesDays: [],
    audit: [{ key: localKey.slice(6), at: '2026-01-01T00:00:00.000Z', action: 'delete', entity: 'fatura', id: 'x' }] }) });
  assert.equal(r.statusCode, 409);
  assert.equal(kv.get(localKey).action, 'create'); // não sobrescrita
});

test('N172 parcial: append-only NX e reparação de órfã fora do índice', async () => {
  reset();
  const entry = { at: '2026-01-01T00:00:00.000Z', action: 'create', entity: 'fatura', id: '2026-01-01', imported: true };
  assert.equal(await putAuditEntry(fakeRedis, 'k1', entry), true);
  // mesma chave, núcleo diferente: não sobrescreve
  assert.equal(await putAuditEntry(fakeRedis, 'k1', { ...entry, action: 'delete' }), false);
  assert.equal(kv.get('audit:k1').action, 'create');

  // órfã: chave sem membro no índice (escrita interrompida) — invisível
  kv.set('audit:orfa-1', { at: '2026-01-02T00:00:00.000Z', action: 'delete', entity: 'fatura', id: '2026-01-01' });
  let exp = (await call(backup, { method: 'GET' })).body;
  assert.equal(exp.data.audit.some(e => e.key === 'orfa-1'), false);
  // import que a contém repara o índice: volta ao export, sem duplicar
  const body = buildExport({ faturas: [], excedentes: [], eredesDays: [], audit: [
    { key: 'orfa-1', at: '2026-01-02T00:00:00.000Z', action: 'delete', entity: 'fatura', id: '2026-01-01' }] });
  let r = await call(backup, { method: 'POST', body });
  assert.equal(r.body.auditImported, 1); // reparação conta como importada
  exp = (await call(backup, { method: 'GET' })).body;
  assert.equal(exp.data.audit.filter(e => e.key === 'orfa-1').length, 1);
  r = await call(backup, { method: 'POST', body });
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]); // idempotente

  // apagar/restore/migrar não apagam nem alteram entradas existentes
  const snapshot = JSON.stringify([...kv.entries()].filter(([k]) => k.startsWith('audit:')).sort());
  await call(fatura, { method: 'POST', body: FAT });
  await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } });
  for (const [k, v] of JSON.parse(snapshot)) assert.deepEqual(kv.get(k), v);
});

test('N173 parcial: manual arquivado visível, restaurável, sem ciclo', async () => {
  reset();
  kv.set('fatura:2025-01-01', { ini: '2025-01-01', fim: '2025-01-31', manual: true, total: 1, kwh: 1 });
  zs.set('faturas', new Set(['2025-01-01']));
  await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  let g = await call(fatura, { method: 'GET' });
  assert.deepEqual(g.body.deleted.map(f => [f.ini, f.manual]), [['2025-01-01', true]]); // visível na API

  // sem auth não restaura
  auth = false;
  assert.equal((await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: '2025-01-01' } })).statusCode, 401);
  auth = true;

  // restore: visível em manualRestored, fora de faturas/deleted/pendentes
  assert.equal((await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: '2025-01-01' } })).body.status, 'restored');
  g = await call(fatura, { method: 'GET' });
  assert.deepEqual([g.body.faturas.length, g.body.deleted.length, g.body.pendingManual], [0, 0, 0]);
  assert.deepEqual(g.body.manualRestored.map(f => f.ini), ['2025-01-01']);

  // migração repetida (com e sem marcador) não re-arquiva o restaurado
  assert.equal((await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} })).body.status, 'same');
  kv.delete('migration:fatura-manual-v1');
  const m = await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} });
  assert.equal(m.body.migrated, 0);
  g = await call(fatura, { method: 'GET' });
  assert.deepEqual(g.body.manualRestored.map(f => f.ini), ['2025-01-01']);

  // apagar outra vez volta à lista de recuperáveis e restaura outra vez
  await call(fatura, { method: 'DELETE', query: { ini: '2025-01-01' } });
  g = await call(fatura, { method: 'GET' });
  assert.deepEqual([g.body.manualRestored.length, g.body.deleted.length], [0, 1]);
  await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: '2025-01-01' } });
  g = await call(fatura, { method: 'GET' });
  assert.deepEqual(g.body.manualRestored.map(f => f.ini), ['2025-01-01']);

  // manual importado depois da migração não fica pendente/invisível
  const imp = buildExport({ faturas: [{ ini: '2025-03-01', fim: '2025-03-31', manual: true, total: 2, kwh: 2 }],
    excedentes: [], eredesDays: [], audit: [] });
  assert.equal((await call(backup, { method: 'POST', body: imp })).body.imported, 1);
  g = await call(fatura, { method: 'GET' });
  assert.equal(g.body.pendingManual, 1);
  assert.equal((await call(fatura, { method: 'POST', query: { action: 'migrate' }, body: {} })).body.migrated, 1);
  g = await call(fatura, { method: 'GET' });
  assert.deepEqual([g.body.pendingManual, g.body.deleted.map(f => f.ini)], [0, ['2025-03-01']]);
  assert.deepEqual(g.body.manualRestored.map(f => f.ini), ['2025-01-01']); // restaurado intacto

  // UI: manuais na lista de apagados rotulados + secção de restaurados
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const s of ['id="fatManual"', 'manual antiga arquivada', 'FATMAN', 'manualRestored',
    'data-del-manual', 'não entra nos cálculos'])
    assert.ok(html.includes(s), s);
  assert.ok(!html.includes('FATDEL.filter(f => f.manual !== true)')); // já não esconde manuais
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = crypto.createHash('sha256').update(inline).digest('base64');
  assert.ok(html.includes(`'sha256-${hash}'`));
});
