// Análise da potência: maiores picos de 15 min e contagem de leituras
// acima de limiares (?t=3.68,4.14,...). N154: ?from&to limita ao
// período, ?k= define o top-K (omissão 10) guardado em memória.
// N154-1: sem período é limitado por omissão aos últimos
// POTENCIA_DEFAULT_DAYS dias — nunca full scan; histórico completo
// só com período explícito (a UI passa o intervalo que tem).
// limitada — nunca todos os picos — e dias por limiar contados em
// streaming sem Set por limiar. Cobertura/comandos medidos em meta.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { internal, sendError, wrap, safeValue } = require('../lib/errors');
const { envInt, parsePeriod, periodDates, defaultPeriod, scanDays, topK } = require('../lib/perf');

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const q = req.query || {};
  const period = parsePeriod(q);
  if (period.error) return sendError(req, res, 400, 'validation_error', `Período inválido (ini: ${safeValue(q.from)}, fim: ${safeValue(q.to)}).`)
  const kMax = envInt('POTENCIA_K_MAX', 50, 1, 500);
  let k = 10;
  if (q.k !== undefined) {
    k = Number(q.k);
    if (!Number.isInteger(k) || k < 1 || k > kMax) return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
  }
  const th = String(q.t || '').split(',').map(Number).filter(v => isFinite(v) && v > 0 && v < 100).slice(0, 24);
  const t0 = Date.now();
  try {
    const r = db.redis();
    const effPeriod = (!period.from && !period.to)
      ? defaultPeriod(envInt('POTENCIA_DEFAULT_DAYS', 366, 1, 3660)) : period;
    const dates = await periodDates(r, effPeriod);
    const peaks = topK(k);
    const cnt = th.map(() => ({ count: 0, days: 0, lastDay: null }));
    let readings = 0;
    const { commands, missing } = await scanDays(r, dates, (date, row) => {
      if (!row) return;
      const len = row.c.length;
      row.c.forEach((kw, idx) => {
        readings++;
        th.forEach((t, j) => {
          if (kw > t) { cnt[j].count++; if (cnt[j].lastDay !== date) { cnt[j].days++; cnt[j].lastDay = date; } }
        });
        const m = Math.floor(idx * 1440 / len);
        peaks.add({ date, time: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, kw });
      });
    });
    return res.status(200).json({
      readings, days: dates.length,
      peaks: peaks.list(),
      thresholds: th.map((t, j) => ({ kw: t, count: cnt[j].count, days: cnt[j].days })),
      meta: {
        from: effPeriod.from, to: effPeriod.to, k, missingDays: missing, incomplete: missing > 0,
        redisCommands: 1 + commands, durationMs: Date.now() - t0,
      },
    });
  } catch (e) {
    return internal(req, res, e);
  }
};
module.exports = wrap(handler);
