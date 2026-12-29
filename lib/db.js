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

const { createAuth } = require('./auth');
const auth = createAuth({ getStore: async () => redis() });
const authOk = (req, res) => auth.authOk(req, res);

module.exports = { redis, authOk, login: auth.login, logout: auth.logout };
