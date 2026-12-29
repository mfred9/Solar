// Estado das ligações: base de dados e Fox. Mostrado no topo do painel.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { foxReport } = require('../lib/fox');

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  const out = { db: {}, fox: {} };

  try {
    const n = await db.redis().zcard('eredes:days');
    out.db = { ok: true, text: `${n} dias guardados` };
  } catch (e) { out.db = { ok: false, text: e.message }; }

  const now = new Date();
  const r = await foxReport(now.getUTCFullYear(), now.getUTCMonth() + 1);
  out.fox = r.ok ? { ok: true, text: 'a responder' } : { ok: false, text: r.error };

  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json(out);
};
