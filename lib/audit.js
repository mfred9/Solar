// N150: auditoria create/update/delete/restore/migrate/import, sem segredos.
// Só em mutações reais: repetição idempotente (same) não audita outra vez.
// N150-fix (N172): auditoria separada dos dados — escrita atómica
// (entrada + índice), exportada com a chave para fusão idempotente no
// import sem apagar nem falsificar entradas existentes.
const crypto = require('crypto');
async function audit(r, action, entity, id) {
  const at = new Date().toISOString();
  const key = crypto.randomUUID();
  const entry = { at, action, entity, id: String(id) };
  if (typeof r.eval === 'function') {
    await r.eval("redis.call('SET', KEYS[1], ARGV[1]); redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3]); return 1",
      ['audit:' + key, 'audit:log'], [JSON.stringify(entry), Date.parse(at), key]);
  } else {
    await r.set('audit:' + key, entry);
    await r.zadd('audit:log', { score: Date.parse(at), member: key });
  }
  return entry;
}
async function auditEntries(r) {
  const ids = await r.zrange('audit:log', 0, -1);
  if (!ids.length) return [];
  const rows = await r.mget(...ids.map(i => 'audit:' + i));
  return rows.map((row, i) => row && { ...row, key: ids[i] }).filter(Boolean);
}
module.exports = { audit, auditEntries };
