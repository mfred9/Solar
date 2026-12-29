// Dados em tempo quase real da Fox: ?action=day&date=AAAA-MM-DD | ?action=now | ?action=total
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { foxHistory, foxGeneration } = require('../lib/fox');
const { validDate, isFuture } = require('../lib/dates');

const TZ = process.env.FOX_TZ || 'Europe/Lisbon';
const VARS = ['generationPower', 'loadsPower', 'gridConsumptionPower', 'feedinPower'];

// diferença (ms) entre a hora local do fuso e UTC num dado instante
function tzOffset(utcMs, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs;
}
function dayRangeMs(date, tz) {
  const guess = Date.parse(date + 'T00:00:00Z');
  const begin = guess - tzOffset(guess, tz);
  return [begin, begin + 86400000 - 1000];
}

// Pede as variáveis; se a Fox recusar alguma, tenta só com a produção.
async function history(begin, end) {
  let r = await foxHistory(begin, end, VARS);
  let partial = false;
  if (!r.ok) { r = await foxHistory(begin, end, ['generationPower']); partial = true; }
  return { ...r, partial };
}

// médias de 5 minutos por variável
function bucket(series) {
  const acc = {};
  for (const [name, pts] of Object.entries(series)) {
    for (const p of pts) {
      if (!isFinite(p.v)) continue;
      const hh = p.t.slice(11, 13), mm = Math.floor(+p.t.slice(14, 16) / 5) * 5;
      const k = `${hh}:${String(mm).padStart(2, '0')}`;
      const o = ((acc[k] = acc[k] || {})[name] = acc[k][name] || { s: 0, n: 0 });
      o.s += p.v; o.n++;
    }
  }
  const t = Object.keys(acc).sort();
  const col = name => t.some(k => acc[k][name]) ? t.map(k => acc[k][name] ? +(acc[k][name].s / acc[k][name].n).toFixed(3) : null) : null;
  return { t, gen: col('generationPower'), load: col('loadsPower'), grid: col('gridConsumptionPower'), feedin: col('feedinPower') };
}

const kwh = a => a ? +(a.reduce((s, v) => s + Math.max(0, v || 0), 0) * 5 / 60).toFixed(2) : null; // kW em passos de 5 min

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
    const x = bucket(r.series);
    // sem medidor de consumo, estima-se a carga: produção + compra − injeção
    if (!x.load && x.gen && x.grid && x.feedin) x.load = x.gen.map((g, i) => +((g || 0) + (x.grid[i] || 0) - (x.feedin[i] || 0)).toFixed(3));
    return res.status(200).json({
      date, partial: r.partial, t: x.t, gen: x.gen, load: x.load, grid: x.grid, feedin: x.feedin,
      kwh: { gen: kwh(x.gen), load: kwh(x.load), grid: kwh(x.grid), feedin: kwh(x.feedin) },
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
