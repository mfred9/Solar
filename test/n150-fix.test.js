// N150-fix (N170–N173): locks backup/import, validação/duplicados do
// import, auditoria separada, restore visível (sintético, Redis falso
// com semântica NX de lock).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { buildExport } = require('../lib/backup');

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
const fatura = require('../api/fatura'), excedente = require('../api/excedente'), backup = require('../api/backup');
const res = () => ({ statusCode: 0, body: null, setHeader() {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (h, req) => { const r = res(); await h({ query: {}, headers: {}, ...req }, r); return r; };
const reset = () => { kv.clear(); zs.clear(); auth = true; };
const FAT = { ini: '2026-01-01', fim: '2026-01-31', nf: 'A1', kwh: 100, en: 10, pot: 5, tax: 1, iva: 2, total: 18 };
const EXC = { nf: 'X1', data: '2026-02-01', lines: [{ ini: '2026-01-01', fim: '2026-01-31', kwh: 10, p: 0.1, v: 1 }], kwh: 10, total: 1 };
const auditEntries = () => [...kv.entries()].filter(([k]) => k.startsWith('audit:') && k !== 'audit:log').map(([, v]) => v);
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('N170: import/export esperam pelos locks das escritas', async () => {
  reset();
  kv.set('lock:faturas', 'outro'); // escrita de fatura em curso
  let done = false;
  const p = call(backup, { method: 'POST', body: buildExport({ faturas: [FAT], excedentes: [], eredesDays: [], audit: [] }) })
    .then(r => { done = true; return r; });
  await sleep(150);
  assert.equal(done, false); // bloqueado no lock partilhado
  assert.equal(kv.has('fatura:2026-01-01'), false); // nada escrito entretanto
  kv.delete('lock:faturas');
  const r = await p;
  assert.deepEqual([r.body.status, r.body.imported], ['imported', 1]);

  kv.set('lock:upload', 'outro'); // upload E-Redes em curso: export espera
  done = false;
  const g = call(backup, { method: 'GET' }).then(r => { done = true; return r; });
  await sleep(150);
  assert.equal(done, false);
  kv.delete('lock:upload');
  assert.equal((await g).statusCode, 200);

  // dois imports concorrentes iguais: um importa, outro é same, 1 auditoria
  reset();
  const body = buildExport({ faturas: [FAT], excedentes: [EXC], eredesDays: [], audit: [] });
  const [a, b] = await Promise.all([call(backup, { method: 'POST', body }), call(backup, { method: 'POST', body })]);
  assert.deepEqual([a.body.status, b.body.status].sort(), ['imported', 'same']);
  assert.equal(auditEntries().filter(e => e.action === 'import').length, 1);
});

test('N171: import valida como as APIs e rejeita duplicados/sobreposições', async () => {
  reset();
  const badCases = [
    { faturas: [{ ...FAT, total: 'x' }] },
    { faturas: [{ ...FAT, nf: 'A:1' }] },
    { faturas: [{ ...FAT, deletedAt: 'não-data' }] },
    { excedentes: [{ ...EXC, nf: 'X:1' }] },
    { excedentes: [{ ...EXC, lines: [{ ini: '2026-02-31', fim: '2026-03-01', kwh: 1, p: 0.1, v: 1 }] }] },
    { excedentes: [{ ...EXC, total: 999 }] }, // total não bate com linhas
    { excedentes: [{ ...EXC, lines: [] }] },
    { eredesDays: [{ date: '2026-01-01', c: [1], i: [1], s: 'E' }] }, // dia incompleto
    { eredesDays: [{ date: '2999-01-01', c: Array(96).fill(0), i: Array(96).fill(0), s: 'E' }] }, // futuro
    { faturas: [FAT, { ...FAT, total: 999 }] }, // duplicado diferente no ficheiro
    { faturas: [FAT, { ...FAT, ini: '2026-01-15', fim: '2026-02-15' }] }, // sobreposição no ficheiro
    { excedentes: [EXC, { ...EXC, nf: 'X2' }] }, // linhas sobrepostas entre registos
  ];
  for (const part of badCases) {
    const data = { faturas: [], excedentes: [], eredesDays: [], audit: [], ...part };
    const r = await call(backup, { method: 'POST', body: buildExport(data) });
    assert.equal(r.statusCode, 400, JSON.stringify(part));
    assert.equal([...kv.keys()].filter(k => !k.startsWith('lock:')).length, 0); // nada escrito
  }
  // duplicado igual colapsa explícito; auditoria fiel ao importado real
  let r = await call(backup, { method: 'POST', body: buildExport(
    { faturas: [FAT, FAT], excedentes: [], eredesDays: [], audit: [] }) });
  assert.deepEqual([r.body.status, r.body.imported, r.body.duplicates], ['imported', 1, 1]);
  assert.deepEqual(auditEntries().map(e => [e.action, e.id]), [['import', '1']]);
  // sobreposição com existente (outro id): 409 sem escrita parcial
  r = await call(backup, { method: 'POST', body: buildExport(
    { faturas: [{ ...FAT, ini: '2026-01-15', fim: '2026-02-15' }], excedentes: [EXC], eredesDays: [], audit: [] }) });
  assert.equal(r.statusCode, 409);
  assert.equal(kv.has('excedente:X1'), false); // parcial não escrito
});

test('N172: auditoria separada — funde sem apagar nem falsificar', async () => {
  reset();
  const history = [
    { at: '2026-01-01T00:00:00.000Z', action: 'create', entity: 'fatura', id: '2026-01-01' },
    { at: '2026-01-02T00:00:00.000Z', action: 'delete', entity: 'fatura', id: '2026-01-01' },
  ];
  const body = buildExport({ faturas: [FAT], excedentes: [], eredesDays: [], audit: history });
  let r = await call(backup, { method: 'POST', body });
  assert.deepEqual([r.body.imported, r.body.auditImported], [1, 2]); // histórico restaurado
  r = await call(backup, { method: 'POST', body });
  assert.deepEqual([r.body.status, r.body.auditImported], ['same', 0]); // reimport não duplica
  assert.equal(auditEntries().length, 3); // 2 histórico + 1 import
  // import sem auditoria não apaga a existente
  r = await call(backup, { method: 'POST', body: buildExport(
    { faturas: [], excedentes: [EXC], eredesDays: [], audit: [] }) });
  assert.equal(r.body.imported, 1);
  assert.equal(auditEntries().length, 4);
  // chave existente com conteúdo diferente: conflito, nada escrito
  const exp = (await call(backup, { method: 'GET' })).body;
  const forged = buildExport({ ...exp.data, faturas: [], excedentes: [],
    audit: [{ ...exp.data.audit[0], action: 'create', id: 'falsificado' }] });
  const before = auditEntries().length;
  r = await call(backup, { method: 'POST', body: forged });
  assert.equal(r.statusCode, 409);
  assert.equal(auditEntries().length, before);
  // entrada de auditoria inválida: 400
  r = await call(backup, { method: 'POST', body: buildExport({ faturas: [], excedentes: [], eredesDays: [],
    audit: [{ at: 'x', action: 'hack', entity: 'fatura', id: '1' }] }) });
  assert.equal(r.statusCode, 400);
});

test('N173: apagados visíveis na API/UI e restore funcional com auth', async () => {
  reset();
  await call(fatura, { method: 'POST', body: FAT });
  await call(excedente, { method: 'POST', body: { nf: EXC.nf, data: EXC.data, lines: EXC.lines } });
  await call(fatura, { method: 'DELETE', query: { ini: FAT.ini } });
  await call(excedente, { method: 'DELETE', query: { nf: 'X1' } });
  let gf = await call(fatura, { method: 'GET' });
  assert.equal(gf.body.faturas.length, 0);
  assert.deepEqual(gf.body.deleted.map(f => f.ini), [FAT.ini]); // visível
  let ge = await call(excedente, { method: 'GET' });
  assert.deepEqual(ge.body.deleted.map(x => x.nf), ['X1']);
  // sem auth: nem listar nem restaurar
  auth = false;
  assert.equal((await call(fatura, { method: 'GET' })).statusCode, 401);
  assert.equal((await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } })).statusCode, 401);
  auth = true;
  assert.equal((await call(fatura, { method: 'POST', query: { action: 'restore' }, body: { ini: FAT.ini } })).body.status, 'restored');
  assert.equal((await call(excedente, { method: 'POST', query: { action: 'restore' }, body: { nf: 'X1' } })).body.status, 'restored');
  gf = await call(fatura, { method: 'GET' });
  assert.deepEqual([gf.body.faturas.length, gf.body.deleted.length], [1, 0]);
  ge = await call(excedente, { method: 'GET' });
  assert.deepEqual([ge.body.excedentes.length, ge.body.deleted.length], [1, 0]);

  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const s of ['id="fatDeleted"', 'id="xDeleted"', 'Restaurar', 'data-restore-ini', 'data-restore-nf',
    "/api/fatura?action=restore", "/api/excedente?action=restore", 'confirm('])
    assert.ok(html.includes(s), s);
  // CSP: hash do script inline confere
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = crypto.createHash('sha256').update(inline).digest('base64');
  assert.ok(html.includes(`'sha256-${hash}'`));
});
