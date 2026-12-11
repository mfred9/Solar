// Função serverless (Vercel): vai buscar o relatório mensal à FoxESS Cloud.
// A chave fica só no servidor (variáveis de ambiente), nunca no browser.
const crypto = require('crypto');
const db = require('../lib/db');

const HOST = 'https://www.foxesscloud.com';
const PATH = '/op/v0/device/report/query';

function authHeaders(path, token) {
  const timestamp = String(Date.now());
  // a Fox exige as sequências literais \r\n (barra+r+barra+n) na assinatura
  const signature = crypto
    .createHash('md5')
    .update(`${path}\\r\\n${token}\\r\\n${timestamp}`)
    .digest('hex');
  return { token, timestamp, signature, lang: 'en', 'Content-Type': 'application/json' };
}

module.exports = async (req, res) => {
  const { FOX_API_KEY, FOX_SN } = process.env;
  if (!FOX_API_KEY || !FOX_SN) {
    return res.status(500).json({ error: 'Faltam as variáveis FOX_API_KEY e/ou FOX_SN na Vercel.' });
  }
  if (!db.authOk(req, res)) return;
  const year = parseInt(req.query.year, 10);
  const month = parseInt(req.query.month, 10);
  if (!(year >= 2015 && year <= 2100) || !(month >= 1 && month <= 12)) {
    return res.status(400).json({ error: 'Parâmetros year e month inválidos.' });
  }
  try {
    const r = await fetch(HOST + PATH, {
      method: 'POST',
      headers: authHeaders(PATH, FOX_API_KEY),
      body: JSON.stringify({
        sn: FOX_SN, year, month, dimension: 'month',
        variables: ['generation', 'feedin', 'gridConsumption'],
      }),
    });
    const j = await r.json();
    if (j.errno !== 0) {
      return res.status(502).json({ error: 'A Fox devolveu um erro.', errno: j.errno, msg: j.msg });
    }
    const out = {};
    for (const v of j.result || []) out[v.variable] = v.values; // um valor (kWh) por dia
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.status(200).json({ year, month, ...out });
  } catch (e) {
    return res.status(502).json({ error: 'Falha a contactar a Fox: ' + e.message });
  }
};
