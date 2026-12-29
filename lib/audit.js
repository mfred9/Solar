// N150: auditoria create/update/delete/restore/migrate/import, sem segredos.
// Só em mutações reais: repetição idempotente (same) não audita outra vez.
// N150-fix (N172): auditoria separada dos dados — escrita atómica
// (entrada + índice), exportada com a chave para fusão idempotente no
// import sem apagar nem falsificar entradas existentes.
// N150-fix2 (N172 parcial): append-only na prática — escrita com NX
// (nunca sobrescreve uma entrada existente; colisão de chave gera outra),
// entradas vindas de import marcadas `imported: true` para nunca se
// confundirem com entradas geradas localmente, e reparação de entradas
// órfãs (chave sem membro no índice) ao fundir no import.
const crypto = require('crypto');

// Núcleo comparável de uma entrada (sem proveniência): o mesmo facto
// auditado localmente ou vindo de backup é o mesmo núcleo.
const auditCore = e => ({ at: e.at, action: e.action, entity: e.entity, id: String(e.id) });

// Grava entrada + índice sem sobrescrever: devolve true se gravou,
// false se a chave já existia (conteúdo intacto, índice reparado se a
// entrada existente for o mesmo núcleo — órfã volta a ser visível).
async function putAuditEntry(r, key, entry) {
  if (typeof r.eval === 'function') {
    const n = await r.eval(
      "if redis.call('SET', KEYS[1], ARGV[1], 'NX') then redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3]); return 1 end; " +
      "local cur = redis.call('GET', KEYS[1]); if cur then local ok, e = pcall(cjson.decode, cur); " +
      "if ok and e.at == ARGV[4] and e.action == ARGV[5] and e.entity == ARGV[6] and tostring(e.id) == ARGV[7] " +
      "then redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3]); return 2 end end; return 0",
      ['audit:' + key, 'audit:log'],
      [JSON.stringify(entry), Date.parse(entry.at), key, entry.at, entry.action, entry.entity, String(entry.id)]);
    return Number(n) > 0;
  }
  const res = await r.set('audit:' + key, entry, { nx: true });
  if (res === null) { // já existia: não sobrescrever; reparar índice se órfã do mesmo núcleo
    const ex = await r.get('audit:' + key);
    const same = ex && JSON.stringify(auditCore(ex)) === JSON.stringify(auditCore(entry));
    if (same) await r.zadd('audit:log', { score: Date.parse(entry.at), member: key });
    return same;
  }
  await r.zadd('audit:log', { score: Date.parse(entry.at), member: key });
  return true;
}

async function audit(r, action, entity, id) {
  const at = new Date().toISOString();
  const entry = { at, action, entity, id: String(id) }; // local: sem marca imported
  for (let i = 0; i < 5; i++) {
    if (await putAuditEntry(r, crypto.randomUUID(), entry)) return entry;
  }
  throw new Error('auditoria: colisão de chave repetida');
}
async function auditEntries(r) {
  const ids = await r.zrange('audit:log', 0, -1);
  if (!ids.length) return [];
  const rows = await r.mget(...ids.map(i => 'audit:' + i));
  return rows.map((row, i) => row && { ...row, key: ids[i] }).filter(Boolean);
}
module.exports = { audit, auditEntries, auditCore, putAuditEntry };
