// N149: lock distribuído Redis (SET NX PX + libertação Lua por token)
// para serializar check-then-write entre instâncias. Sem lock, dois
// pedidos paralelos leem o mesmo estado e ambos escrevem/contam.
const crypto = require('crypto');
const RELEASE_LUA = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function withLock(redis, key, fn, { ttlMs = 30000, retries = 250, waitMs = 20 } = {}) {
  const token = crypto.randomUUID();
  let acquired = false;
  for (let i = 0; i < retries && !acquired; i++) {
    const r = await redis.set(key, token, { nx: true, px: ttlMs });
    // Upstash devolve 'OK'/null; stores falsos em teste podem devolver undefined.
    acquired = r === 'OK' || r === true || (r === undefined && (await redis.get(key)) === token);
    if (!acquired) await sleep(waitMs);
  }
  if (!acquired) throw new Error('lock timeout');
  const renew = setInterval(() => {
    if (typeof redis.eval === 'function')
      redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end", [key], [token, ttlMs]).catch(() => {});
  }, Math.floor(ttlMs / 3));
  try { return await fn(); }
  finally { clearInterval(renew);
    try {
      if (typeof redis.eval === 'function') await redis.eval(RELEASE_LUA, [key], [token]);
      else if ((await redis.get(key)) === token) await redis.del(key);
    } catch { /* TTL liberta */ }
  }
}
// N150-fix (N170): locks das coleções de dados, sempre nesta ordem.
// Escritas individuais seguram um; backup (export/import) segura todos,
// para snapshot consistente e import sem corrida com escritas. Quem
// escreve só adquire um lock, por isso não há deadlock.
const DATA_LOCKS = ['lock:faturas', 'lock:excedentes', 'lock:upload'];
async function withLocks(redis, keys, fn, opts) {
  if (!keys.length) return fn();
  return withLock(redis, keys[0], () => withLocks(redis, keys.slice(1), fn, opts), opts);
}
module.exports = { withLock, withLocks, DATA_LOCKS, RELEASE_LUA };
