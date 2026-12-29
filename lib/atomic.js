// N149-4: registo + índice atómicos via Lua; fallback sequencial só
// para stores sem eval (fake em teste), sem mascarar erros.
async function putRecord(r, key, rec, index, score, member) {
  if (typeof r.eval === 'function') {
    await r.eval("redis.call('SET', KEYS[1], ARGV[1]); redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3]); return 1",
      [key, index], [JSON.stringify(rec), score, member]);
  } else { await r.set(key, rec); await r.zadd(index, { score, member }); }
}
async function delRecord(r, key, index, member) {
  if (typeof r.eval === 'function') {
    await r.eval("redis.call('DEL', KEYS[1]); redis.call('ZREM', KEYS[2], ARGV[1]); return 1",
      [key, index], [member]);
  } else { await r.del(key); await r.zrem(index, member); }
}
// N150: soft-delete atómico — grava registo com deletedAt, sai do índice
// principal e entra no índice de apagados (recuperável, sem purga: §18).
async function softDeleteRecord(r, key, rec, index, trash, member, score) {
  if (typeof r.eval === 'function') {
    await r.eval("redis.call('SET', KEYS[1], ARGV[1]); redis.call('ZREM', KEYS[2], ARGV[3]); redis.call('ZADD', KEYS[3], ARGV[2], ARGV[3]); return 1",
      [key, index, trash], [JSON.stringify(rec), score, member]);
  } else { await r.set(key, rec); await r.zrem(index, member); await r.zadd(trash, { score, member }); }
}
async function restoreRecord(r, key, rec, index, trash, member, score) {
  if (typeof r.eval === 'function') {
    await r.eval("redis.call('SET', KEYS[1], ARGV[1]); redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3]); redis.call('ZREM', KEYS[3], ARGV[3]); return 1",
      [key, index, trash], [JSON.stringify(rec), score, member]);
  } else { await r.set(key, rec); await r.zadd(index, { score, member }); await r.zrem(trash, member); }
}
module.exports = { putRecord, delRecord, softDeleteRecord, restoreRecord };
