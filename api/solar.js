// Dados em tempo quase real da Fox: ?action=day&date=AAAA-MM-DD | ?action=now | ?action=total
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { foxHistory, foxGeneration } = require('../lib/fox');
const { validDate, isFuture } = require('../lib/dates');
const { dayRangeMs, bucketDay, kwhComplete } = require('../lib/dayseries');

const TZ = process.env.FOX_TZ || 'Europe/Lisbon';
const VARS = ['generationPower', 'loadsPower', 'gridConsumptionPower', 'feedinPower'];

// Pede as variáveis; se a Fox recusar alguma, tenta só com a produção.
async function history(begin, end) {
  let r = await foxHistory(begin, end, VARS);
  let partial = false;
  if (!r.ok) { r = await foxHistory(begin, end, ['generationPower']); partial = true; }
  return { ...r, partial };
}
module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const a = req.query.action;

  if (a === 'day') {
    const date = String(req.query.date || '');
    if (!validDate(date) || isFuture(date)) return res.status(400).json({ error: `Data inválida em «date»: ${date}.` });
    const [b, e] = dayRangeMs(date, TZ);
    const r = await history(b, e);
    if (!r.ok) return res.status(502).json({ error: 'Serviço externo indisponível. Tente mais tarde.' });
    const x = bucketDay(r.series, date, TZ);
    // sem medidor de consumo, estima-se a carga: produção + compra − injeção
    let loadEstimated = false;
    if (!x.load && x.gen && x.grid && x.feedin) {
      loadEstimated = true;
      x.load = x.gen.map((g, i) => {
        if (g == null || x.grid[i] == null || x.feedin[i] == null) return null;
        const v = +(g + x.grid[i] - x.feedin[i]).toFixed(3);
        return v < 0 ? null : v; // negativo explícito como lacuna, sem clamp
      });
      const received = x.load.filter(v => v != null).length;
      const comp = ['generationPower', 'gridConsumptionPower', 'feedinPower'].map(n => x.coverage[n]);
      x.coverage.loadsPower = {
        expected: x.t.length, received, estimated: true,
        // Densidade da estimativa é a dos componentes, não só valores presentes.
        complete: received === x.t.length && comp.every(c => c.complete),
        componentDensity: comp.map(c => ({ aligned: c.aligned, expected: c.expected, complete: c.complete })),
      };
    }
    const cov = x.coverage;
    const incomplete = Object.entries(cov).filter(([, c]) => !c.complete).map(([n]) => n);
    return res.status(200).json({
      date, partial: r.partial, t: x.t, tIso: x.tIso, dayHours: x.dayHours,
      gen: x.gen, load: x.load, grid: x.grid, feedin: x.feedin,
      loadEstimated, loadFormula: loadEstimated ? 'gen + grid - feedin (estimativa, não medição)' : null,
      coverage: cov, invalid: x.invalid, duplicateAmbiguous: x.duplicateAmbiguous,
      incompleteReason: incomplete.length ? `cobertura incompleta: ${incomplete.join(', ')}` : null,
      kwh: {
        gen: kwhComplete(x.gen, cov.generationPower.complete),
        load: kwhComplete(x.load, cov.loadsPower.complete),
        grid: kwhComplete(x.grid, cov.gridConsumptionPower.complete),
        feedin: kwhComplete(x.feedin, cov.feedinPower.complete),
      },
    });
  }

  if (a === 'now') {
    const end = Date.now();
    const r = await history(end - 3 * 3600000, end);
    if (!r.ok) return res.status(502).json({ error: 'Serviço externo indisponível. Tente mais tarde.' });
    const last = name => { const p = (r.series[name] || []).filter(q => isFinite(q.v)).pop(); return p ? p : null; };
    const g = last('generationPower');
    return res.status(200).json({ time: g ? g.t : null, gen: g ? g.v : null,
      load: (last('loadsPower') || {}).v ?? null, grid: (last('gridConsumptionPower') || {}).v ?? null, feedin: (last('feedinPower') || {}).v ?? null });
  }

  if (a === 'total') {
    const r = await foxGeneration();
    if (!r.ok) return res.status(502).json({ error: 'Serviço externo indisponível. Tente mais tarde.' });
    return res.status(200).json(r.result || {});
  }

  return res.status(400).json({ error: 'action inválida.' });
};
