// N150: auditoria create/update/delete/restore/migrate/import, sem segredos.
// Só em mutações reais: repetição idempotente (same) não audita outra vez.
const crypto = require('crypto');
async function audit(r, action, entity, id) {
  const at = new Date().toISOString();
  const key = crypto.randomUUID();
  const entry = { at, action, entity, id: String(id) };
  await r.set('audit:' + key, entry);
  await r.zadd('audit:log', { score: Date.parse(at), member: key });
  return entry;
}
async function auditEntries(r) {
  const ids = await r.zrange('audit:log', 0, -1);
  if (!ids.length) return [];
  const rows = await r.mget(...ids.map(i => 'audit:' + i));
  return rows.filter(Boolean);
}
module.exports = { audit, auditEntries };
