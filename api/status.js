// Estado das ligações: base de dados e Fox. Mostrado no topo do painel.
// N154: cache com TTL (STATUS_CACHE_TTL_MS, omissão 60 s — decisão
// final do Fred pendente, §18) e stale rotulado: se o refresh falhar,
// o último estado conhecido é devolvido marcado como cache antigo,
// nunca apresentado como fresco. Single-flight em pedidos concorrentes.
// N154-2: cache dentro do TTL também vem rotulada no texto mostrado
// (idade), e qualquer mutação auditada incrementa status:version no
// Redis, invalidando a cache mesmo dentro do TTL e entre instâncias.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { sendError, wrap } = require('../lib/errors');
const { foxReport } = require('../lib/fox');
const { envInt, statusCache } = require('../lib/perf');

const cache = statusCache(envInt('STATUS_CACHE_TTL_MS', 60000, 0, 3600000));

async function refresh() {
  const out = { db: {}, fox: {} };
  try {
    const n = await db.redis().zcard('eredes:days');
    out.db = { ok: true, text: `${n} dias guardados` };
  } catch (e) { out.db = { ok: false, text: 'indisponível' }; }
  const now = new Date();
  const r = await foxReport(now.getUTCFullYear(), now.getUTCMonth() + 1);
  out.fox = r.ok ? { ok: true, text: 'a responder' } : { ok: false, text: 'indisponível' };
  // Só cachear estado totalmente fresco; falha parcial não fica
  // congelada pelo TTL — o próximo pedido tenta outra vez.
  if (!out.db.ok || !out.fox.ok) { const e = new Error('estado parcial'); e.partial = out; throw e; }
  return out;
}

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  try {
    let version = null;
    try { version = await db.redis().get('status:version'); } catch (e) { /* sem versão: TTL manda */ }
    const { value, cached, stale, ageMs } = await cache.get(refresh, Date.now(), version ?? 0);
    const out = JSON.parse(JSON.stringify(value));
    if (cached) {
      const label = ` (cache de há ${Math.round(ageMs / 1000)} s)`;
      out.db.text += label; out.fox.text += label;
    }
    return res.status(200).json({ ...out, cache: { cached, stale, ageMs } });
  } catch (e) {
    if (e.partial) return res.status(200).json({ ...e.partial, cache: { cached: false, stale: false, ageMs: 0 } });
    return res.status(200).json({
      db: { ok: false, text: 'indisponível' }, fox: { ok: false, text: 'indisponível' },
      cache: { cached: false, stale: false, ageMs: 0 },
    });
  }
};
module.exports = wrap(handler);
module.exports._cache = cache;
