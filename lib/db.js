// Ligação à base de dados (Upstash Redis, instalado pela Vercel) e palavra-passe.
const { Redis } = require('@upstash/redis');
let client;

function redis() {
  if (!client) {
    const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
    if (!url || !token) throw new Error('Base de dados não ligada ao projeto (ver INSTALAR.md, passo 4).');
    client = new Redis({ url, token });
  }
  return client;
}

function authOk(req, res) {
  const p = process.env.DASH_PASSWORD;
  if (!p || req.headers['x-dash-password'] !== p) {
    res.status(401).json({ error: 'Palavra-passe inválida.' });
    return false;
  }
  return true;
}

module.exports = { redis, authOk };
