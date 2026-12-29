// Relatórios de energia da Fox: ?year=2026 (12 meses) | ?year&month (dias) | ?year&month&day (horas).
// A chave fica só no servidor (variáveis de ambiente), nunca no browser.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { foxReport } = require('../lib/fox');

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const year = parseInt(req.query.year, 10);
  const month = req.query.month ? parseInt(req.query.month, 10) : undefined;
  const day = req.query.day ? parseInt(req.query.day, 10) : undefined;
  if (!(year >= 2015 && year <= 2100) || (month !== undefined && !(month >= 1 && month <= 12)) ||
      (day !== undefined && (!month || !(day >= 1 && day <= 31)))) {
    return res.status(400).json({ error: 'Parâmetros inválidos (year, month, day).' });
  }
  const r = await foxReport(year, month, day);
  if (!r.ok) return res.status(502).json({ error: r.error, errno: r.errno });
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.status(200).json({ year, month, day, ...r.data });
};
