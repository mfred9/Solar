// N149: lock distribuído Redis (SET NX PX + libertação Lua por token)
// para serializar check-then-write entre instâncias. Sem lock, dois
// pedidos paralelos leem o mesmo estado e ambos escrevem/contam.
const crypto = require('crypto');
const RELEASE_LUA = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function withLock(redis, key, fn, { ttlMs = 10000, retries = 100, waitMs = 20 } = {}) {
  const token = crypto.randomUUID();
  let acquired = false;
  for (let i = 0; i < retries && !acquired; i++) {
    const r = await redis.set(key, token, { nx: true, px: ttlMs });
    // Upstash devolve 'OK'/null; stores falsos em teste podem devolver undefined.
    acquired = r === 'OK' || r === true || (r === undefined && (await redis.get(key)) === token);
    if (!acquired) await sleep(waitMs);
  }
  if (!acquired) throw new Error('lock timeout');
  try { return await fn(); }
  finally {
    try {
      if (typeof redis.eval === 'function') await redis.eval(RELEASE_LUA, [key], [token]);
      else if ((await redis.get(key)) === token) await redis.del(key);
    } catch { /* TTL liberta */ }
  }
}
module.exports = { withLock, RELEASE_LUA };
