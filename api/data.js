// Devolve todos os dias guardados, já resumidos (totais, pico e perfil por hora).
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  try {
    const r = db.redis();
    const dates = await r.zrange('eredes:days', 0, -1);
    const days = [];
    for (let k = 0; k < dates.length; k += 100) {
      const chunk = dates.slice(k, k + 100);
      const rows = await r.mget(...chunk.map(d => 'eredes:day:' + d));
      rows.forEach((row, n) => {
        if (!row) return;
        const h = Array(24).fill(0), j = Array(24).fill(0);
        const len = row.c.length;
        row.c.forEach((v, idx) => { // em dias de mudança de hora (92/100) o mapeamento é aproximado
          const hh = Math.min(23, Math.floor(idx * 24 / len));
          h[hh] += v / 4; j[hh] += row.i[idx] / 4;
        });
        days.push({
          d: chunk[n], s: row.s,
          c: row.c.reduce((a, b) => a + b, 0) / 4, // kW médios em 15 min -> kWh
          i: row.i.reduce((a, b) => a + b, 0) / 4,
          p: Math.max(...row.c), h, j,
        });
      });
    }
    applyApiHeaders(res);
    return res.status(200).json({ days });
  } catch (e) {
    // Visitante não recebe detalhe interno (mensagem/stack do store).
    applyApiHeaders(res);
    return res.status(500).json({ error: 'Erro ao ler os dados. Tente mais tarde.' });
  }
};
