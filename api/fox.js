// Relatórios de energia da Fox: ?year=2026 (12 meses) | ?year&month (dias) | ?year&month&day (horas).
// A chave fica só no servidor (variáveis de ambiente), nunca no browser.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { foxReport } = require('../lib/fox');
const { validYmd, todayLisbon } = require('../lib/dates');

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const int = v => /^\d+$/.test(String(v)) ? parseInt(v, 10) : NaN;
  const year = int(req.query.year);
  const month = req.query.month ? int(req.query.month) : undefined;
  const day = req.query.day ? int(req.query.day) : undefined;
  const ini = `${year}-${String(month || 1).padStart(2, '0')}-${String(day || 1).padStart(2, '0')}`;
  if (!(year >= 2015 && year <= 2100) || !validYmd(year, month, day) || ini > todayLisbon()) {
    return res.status(400).json({ error: `Parâmetros inválidos (year: ${req.query.year}, month: ${req.query.month}, day: ${req.query.day}).` });
  }
  const r = await foxReport(year, month, day);
  if (!r.ok) return res.status(502).json({ error: 'Serviço externo indisponível. Tente mais tarde.' });
    return res.status(200).json({ year, month, day, ...r.data });
};
