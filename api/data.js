// Dias guardados resumidos. N154: ?from&to limita ao período (zrange
// por score), ?limit&offset pagina com corte no índice, ?aggregate=month
// devolve agregados mensais em streaming. N154-1: sem parâmetros é
// limitado por omissão (últimos DATA_DEFAULT_DAYS dias, página
// DATA_DEFAULT_LIMIT) — nunca full scan; histórico completo só com
// período/paginação explícitos (a UI pagina).
// Cobertura explícita: dias do índice sem linha válida contam como
// missing e marcam incomplete, nunca viram zero silencioso.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { internal, sendError, wrap, safeValue } = require('../lib/errors');
const { envInt, parsePeriod, periodDates, periodPage, periodCount, defaultPeriod, scanDays, daySummary, monthlyAggregate } = require('../lib/perf');

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const q = req.query || {};
  const period = parsePeriod(q);
  if (period.error) return sendError(req, res, 400, 'validation_error', `Período inválido (ini: ${safeValue(q.from)}, fim: ${safeValue(q.to)}).`)
  if (q.aggregate && q.aggregate !== 'month') return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
  const pageMax = envInt('DATA_PAGE_MAX', 1000, 1, 10000);
  let limit = null, offset = 0;
  if (q.limit !== undefined) {
    limit = Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > pageMax) return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
  }
  if (q.offset !== undefined) {
    offset = Number(q.offset);
    if (!Number.isInteger(offset) || offset < 0) return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
  }
  const t0 = Date.now();
  try {
    const r = db.redis();
    // Sem período nem paginação nem agregado: período+ página por
    // omissão limitados. Agregado explícito mantém streaming do
    // período pedido (resposta limitada a pageMax meses).
    const bare = !period.from && !period.to && q.limit === undefined && q.offset === undefined && !q.aggregate;
    const effPeriod = bare ? defaultPeriod(envInt('DATA_DEFAULT_DAYS', 366, 1, 3660)) : period;
    const defaultLimit = Math.min(envInt('DATA_DEFAULT_LIMIT', 366, 1, 10000), pageMax);
    const effectiveLimit = limit ?? (bare ? defaultLimit : pageMax);
    if (q.aggregate === 'month') {
      const dates = await periodDates(r, effPeriod);
      const agg = monthlyAggregate();
      const { commands, missing } = await scanDays(r, dates, (d, row) => agg.add(d, row));
      const allMonths = agg.list();
      const months = allMonths.slice(offset, offset + effectiveLimit);
      return res.status(200).json({
        months,
        meta: {
          from: effPeriod.from, to: effPeriod.to, totalDays: dates.length,
          offset, limit: effectiveLimit, returned: months.length,
          missingDays: missing, incomplete: missing > 0,
          hasMore: offset + months.length < allMonths.length,
          redisCommands: 1 + commands, durationMs: Date.now() - t0,
        },
      });
    }
    // Corte no índice antes do fetch; total por zcount, sem buscar datas.
    const totalDays = await periodCount(r, effPeriod);
    const page = await periodPage(r, effPeriod, offset, effectiveLimit);
    const days = [];
    const { commands, missing } = await scanDays(r, page, (d, row) => { if (row) days.push(daySummary(d, row)); });
    return res.status(200).json({
      days,
      meta: {
        from: effPeriod.from, to: effPeriod.to, totalDays,
        offset, limit: effectiveLimit, returned: days.length, missingDays: missing,
        incomplete: missing > 0, hasMore: offset + page.length < totalDays,
        redisCommands: 2 + commands, durationMs: Date.now() - t0,
      },
    });
  } catch (e) {
    applyApiHeaders(res);
    return internal(req, res, e);
  }
};
module.exports = wrap(handler);
