// Relatórios de energia da Fox: ?year=2026 (12 meses) | ?year&month (dias) | ?year&month&day (horas).
// A chave fica só no servidor (variáveis de ambiente), nunca no browser.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { upstream, sendError, wrap, safeValue } = require('../lib/errors');
const { foxReport } = require('../lib/fox');
const { validFoxPeriod } = require('../lib/dates');

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const int = v => /^\d+$/.test(String(v)) ? parseInt(v, 10) : NaN;
  const year = int(req.query.year);
  const month = req.query.month ? int(req.query.month) : undefined;
  const day = req.query.day ? int(req.query.day) : undefined;
  if (!validFoxPeriod(year, month, day)) {
    return sendError(req, res, 400, 'validation_error', `Parâmetros inválidos (year: ${safeValue(req.query.year)}, month: ${safeValue(req.query.month)}, day: ${safeValue(req.query.day)}).`)
  }
  const r = await foxReport(year, month, day);
  if (!r.ok) return upstream(req, res, r.error);
    return res.status(200).json({ year, month, day, ...r.data });
};
module.exports = wrap(handler);
