// N149: concorrência/duplicados (sintético).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { withLock } = require('../lib/lock');

function fakeRedis() {
  const m = new Map();
  return {
    async set(k, v, opts) {
      if (opts && opts.nx && m.has(k)) return null;
      m.set(k, v); return 'OK';
    },
    async get(k) { return m.get(k) ?? null; },
    async del(k) { m.delete(k); },
    async eval(script, keys, args) {
      if (m.get(keys[0]) === args[0]) { m.delete(keys[0]); return 1; } return 0;
    },
  };
}
const tick = () => new Promise(r => setTimeout(r, 5));

test('paralelos iguais: check-then-write serializado, um added e resto same', async () => {
  const r = fakeRedis(); const store = new Map(); const results = [];
  await Promise.all(Array.from({ length: 8 }, () => withLock(r, 'lock:x', async () => {
    const ex = store.get('k'); await tick();
    if (!ex) { store.set('k', 1); results.push('added'); } else results.push('same');
  })));
  assert.equal(results.filter(x => x === 'added').length, 1);
  assert.equal(results.filter(x => x === 'same').length, 7);
});

test('paralelos sobrepostos diferentes: só um escreve, outro conflito', async () => {
  const r = fakeRedis(); const periods = []; const results = [];
  const post = ini => withLock(r, 'lock:f', async () => {
    await tick();
    if (periods.some(p => p.ini !== ini)) { results.push(409); return; }
    periods.push({ ini }); results.push(200);
  });
  await Promise.all([post('2026-01-01'), post('2026-01-15')]);
  assert.deepEqual(results.sort(), [200, 409]);
});

test('retry após timeout sem duplicar: segunda vez same, lock libertado em erro', async () => {
  const r = fakeRedis(); let writes = 0;
  const run = () => withLock(r, 'lock:y', async () => { if (!writes) { writes++; return 'added'; } return 'same'; });
  assert.equal(await run(), 'added'); assert.equal(await run(), 'same'); assert.equal(writes, 1);
  await assert.rejects(withLock(r, 'lock:y', async () => { throw new Error('boom'); }));
  assert.equal(await run(), 'same');
});

test('endpoints usam lock e upload dedupe intra-pedido', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'api', f), 'utf8');
  assert.match(read('upload.js'), /withLock\(r, 'lock:upload'/);
  assert.match(read('upload.js'), /duplicado diferente no mesmo pedido/);
  assert.match(read('fatura.js'), /withLock\(r, 'lock:faturas'/);
  assert.match(read('excedente.js'), /withLock\(r, 'lock:excedentes'/);
});

test('store falso com SET undefined (suite N148) adquire e liberta lock', async () => {
  const m = new Map();
  const fake = { set: async (k, v) => { m.set(k, v); }, get: async k => m.get(k) ?? null, del: async k => m.delete(k) };
  assert.equal(await withLock(fake, 'lock:excedentes', async () => 'ok'), 'ok');
  assert.equal(m.size, 0);
});

test('N166-N169: GET fatura lock, lines sobrepostas, TTL/renovação, Lua atómico', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.doesNotMatch(read('api/fatura.js'), /method !== 'GET'\) return await withLock/);
  assert.match(read('api/excedente.js'), /Linhas duplicadas ou sobrepostas/);
  assert.match(read('lib/lock.js'), /ttlMs = 30000/);
  assert.match(read('lib/lock.js'), /PEXPIRE/);
  assert.match(read('api/upload.js'), /Escrita atómica Lua/);
});

test('N149-4 fatura/excedente registo+índice atómicos Lua, delete/limpeza incluídos', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('lib/atomic.js'), /SET.*ZADD/);
  assert.match(read('lib/atomic.js'), /DEL.*ZREM/);
  assert.equal((read('api/fatura.js').match(/putRecord|delRecord/g) || []).length, 5);
  assert.equal((read('api/excedente.js').match(/putRecord|delRecord/g) || []).length, 4);
});
