// Dias guardados resumidos. N154: ?from&to limita ao período (zrange
// por score), ?limit&offset pagina, ?aggregate=month devolve agregados
// mensais em streaming. Sem parâmetros mantém o comportamento atual.
// Cobertura explícita: dias do índice sem linha válida contam como
// missing e marcam incomplete, nunca viram zero silencioso.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { envInt, parsePeriod, periodDates, scanDays, daySummary, monthlyAggregate } = require('../lib/perf');

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const q = req.query || {};
  const period = parsePeriod(q);
  if (period.error) return res.status(400).json({ error: period.error });
  if (q.aggregate && q.aggregate !== 'month') return res.status(400).json({ error: `Agregado inválido em «aggregate»: ${q.aggregate}.` });
  const pageMax = envInt('DATA_PAGE_MAX', 1000, 1, 10000);
  let limit = null, offset = 0;
  if (q.limit !== undefined) {
    limit = Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > pageMax) return res.status(400).json({ error: `Limite inválido em «limit»: ${q.limit} (1–${pageMax}).` });
  }
  if (q.offset !== undefined) {
    offset = Number(q.offset);
    if (!Number.isInteger(offset) || offset < 0) return res.status(400).json({ error: `Deslocamento inválido em «offset»: ${q.offset}.` });
  }
  const t0 = Date.now();
  try {
    const r = db.redis();
    const dates = await periodDates(r, period);
    const meta = { from: period.from, to: period.to, totalDays: dates.length };
    // offset sem limit não contorna o teto de página: pagina com
    // pageMax. Sem limit nem offset mantém o comportamento atual.
    const effectiveLimit = limit ?? (q.offset !== undefined ? pageMax : null);
    if (q.aggregate === 'month') {
      const agg = monthlyAggregate();
      const { commands, missing } = await scanDays(r, dates, (d, row) => agg.add(d, row));
      const allMonths = agg.list();
      const months = effectiveLimit ? allMonths.slice(offset, offset + effectiveLimit) : allMonths.slice(offset);
      return res.status(200).json({
        months,
        meta: {
          ...meta, offset, limit: effectiveLimit, returned: months.length,
          missingDays: missing, incomplete: missing > 0,
          hasMore: offset + months.length < allMonths.length,
          redisCommands: 1 + commands, durationMs: Date.now() - t0,
        },
      });
    }
    const page = effectiveLimit ? dates.slice(offset, offset + effectiveLimit) : dates.slice(offset);
    const days = [];
    const { commands, missing } = await scanDays(r, page, (d, row) => { if (row) days.push(daySummary(d, row)); });
    return res.status(200).json({
      days,
      meta: {
        ...meta, offset, limit: effectiveLimit, returned: days.length, missingDays: missing,
        incomplete: missing > 0, hasMore: offset + page.length < dates.length,
        redisCommands: 1 + commands, durationMs: Date.now() - t0,
      },
    });
  } catch (e) {
    applyApiHeaders(res);
    return res.status(500).json({ error: 'Erro ao ler os dados. Tente mais tarde.' });
  }
};
