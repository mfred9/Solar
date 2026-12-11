// Função serverless (Vercel): vai buscar o relatório mensal à FoxESS Cloud.
// A chave fica só no servidor (variáveis de ambiente), nunca no browser.
const db = require('../lib/db');
const { foxReport } = require('../lib/fox');

module.exports = async (req, res) => {
  if (!db.authOk(req, res)) return;
  const year = parseInt(req.query.year, 10);
  const month = parseInt(req.query.month, 10);
  if (!(year >= 2015 && year <= 2100) || !(month >= 1 && month <= 12)) {
    return res.status(400).json({ error: 'Parâmetros year e month inválidos.' });
  }
  const r = await foxReport(year, month);
  if (!r.ok) return res.status(502).json({ error: r.error, errno: r.errno });
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.status(200).json({ year, month, ...r.data });
};
