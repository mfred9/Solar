// Análise da potência: maiores picos de 15 min e contagem de leituras acima de limiares (?t=3.68,4.14,...).
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const th = String(req.query.t || '').split(',').map(Number).filter(v => isFinite(v) && v > 0 && v < 100).slice(0, 24);
  try {
    const r = db.redis();
    const dates = await r.zrange('eredes:days', 0, -1);
    const peaks = [];                       // todos os picos candidatos (guarda só os maiores)
    const cnt = th.map(() => ({ count: 0, days: new Set() }));
    let readings = 0;
    for (let k = 0; k < dates.length; k += 100) {
      const chunk = dates.slice(k, k + 100);
      const rows = await r.mget(...chunk.map(d => 'eredes:day:' + d));
      rows.forEach((row, n) => {
        if (!row) return;
        const len = row.c.length;
        row.c.forEach((kw, idx) => {
          readings++;
          th.forEach((t, j) => { if (kw > t) { cnt[j].count++; cnt[j].days.add(chunk[n]); } });
          if (kw > 1.5) {                   // só vale a pena guardar leituras relevantes para o top
            const m = Math.floor(idx * 1440 / len);       // minutos desde as 00:00 (aprox. nos dias de mudança de hora)
            peaks.push({ date: chunk[n], time: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, kw });
          }
        });
      });
    }
    peaks.sort((a, b) => b.kw - a.kw);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      readings, days: dates.length,
      peaks: peaks.slice(0, 10),
      thresholds: th.map((t, j) => ({ kw: t, count: cnt[j].count, days: cnt[j].days.size })),
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
