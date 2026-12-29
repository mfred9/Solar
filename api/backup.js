// N150: exportação completa JSON (schema/versão/checksum) e importação
// idempotente com validação prévia — conflito não escreve nada parcial.
// Purga/retenção/encriptação/local: decisões do Fred (§18), não implementadas.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { withLock } = require('../lib/lock');
const { putRecord, softDeleteRecord } = require('../lib/atomic');
const { audit, auditEntries } = require('../lib/audit');
const { buildExport, verifyExport } = require('../lib/backup');
const { validDate, validPeriod } = require('../lib/dates');

const COLLECTIONS = [
  { name: 'faturas', index: 'faturas', trash: 'faturas:deleted', prefix: 'fatura:', id: r => r.ini, score: r => Number(r.ini.replace(/-/g, '')) },
  { name: 'excedentes', index: 'excedentes', trash: 'excedentes:deleted', prefix: 'excedente:', id: r => r.nf, score: r => Number(r.data.replace(/-/g, '')) },
  { name: 'eredesDays', index: 'eredes:days', trash: null, prefix: 'eredes:day:', id: r => r.date, score: r => Number(r.date.replace(/-/g, '')) },
];

async function rowsOf(r, c, index) {
  const ids = await r.zrange(index, 0, -1);
  return ids.length ? (await r.mget(...ids.map(i => c.prefix + i))).filter(Boolean) : [];
}
async function collect(r) {
  const data = {};
  for (const c of COLLECTIONS) {
    data[c.name] = await rowsOf(r, c, c.index);
    if (c.trash) data[c.name].push(...await rowsOf(r, c, c.trash)); // apagados incluídos: restore no round-trip
  }
  data.audit = await auditEntries(r);
  return data;
}
function validRecord(c, rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (c.name === 'faturas') return validPeriod(rec.ini, rec.fim, 400);
  if (c.name === 'excedentes') return typeof rec.nf === 'string' && rec.nf && validDate(rec.data) && Array.isArray(rec.lines);
  return validDate(rec.date) && Array.isArray(rec.c) && Array.isArray(rec.i);
}

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  try {
    const r = db.redis();
    if (req.method === 'GET') return res.status(200).json(buildExport(await collect(r))); // GET nunca escreve
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método não suportado.' });
    const err = verifyExport(req.body);
    if (err) return res.status(400).json({ error: `Backup inválido: ${err}.` });
    for (const c of COLLECTIONS)
      for (const rec of req.body.data[c.name])
        if (!validRecord(c, rec)) return res.status(400).json({ error: `Registo inválido em ${c.name}: ${c.id(rec) || '?'}.` });
    return await withLock(r, 'lock:backup', async () => {
      const plan = [], conflicts = [];
      for (const c of COLLECTIONS) for (const rec of req.body.data[c.name]) {
        const key = c.prefix + c.id(rec);
        const ex = await r.get(key);
        if (!ex) plan.push([c, key, rec]);
        else if (JSON.stringify(ex) !== JSON.stringify(rec)) conflicts.push(`${c.name}:${c.id(rec)}`);
      }
      if (conflicts.length)
        return res.status(409).json({ error: `Conflito com registos existentes (${conflicts.join(', ')}). Nada foi escrito.` });
      for (const [c, key, rec] of plan) {
        if (rec.deletedAt && c.trash)
          await softDeleteRecord(r, key, rec, c.index, c.trash, c.id(rec), c.score(rec));
        else await putRecord(r, key, rec, c.index, c.score(rec), c.id(rec));
      }
      if (plan.length) await audit(r, 'import', 'backup', String(plan.length));
      return res.status(200).json({ status: plan.length ? 'imported' : 'same', imported: plan.length });
    });
  } catch (e) {
    return res.status(500).json({ error: 'Erro interno. Tente mais tarde.' });
  }
};
