// Recebe dias completos lidos do Excel da E-Redes e grava-os sem duplicar.
// Chave de cada dia: eredes:day:AAAA-MM-DD  (gravar o mesmo dia outra vez não cria duplicados).
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { internal, sendError, wrap } = require('../lib/errors');
const { validDate, isFuture } = require('../lib/dates');
const { withLock } = require('../lib/lock');
const { auditBegin, auditFinish, auditRepair } = require('../lib/audit');

const OK_LENGTHS = [92, 96, 100]; // 96 intervalos de 15 min; 92/100 nos dias de mudança de hora
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (req.method !== 'POST') return sendError(req, res, 405, 'method_not_allowed', 'Use POST.')
  if (!(await db.authOk(req, res))) return;
  const days = req.body && req.body.days;
  if (!Array.isArray(days) || days.length > 62) {
    return sendError(req, res, 400, 'validation_error', 'Pedido inválido (máx. 62 dias por envio).')
  }

  const out = { added: 0, same: 0, updated: 0, kept: 0, rejected: [] };
  const valid = [];
  for (const d of days) {
    const bad = (why) => out.rejected.push({ date: d && d.date, reason: why });
    if (!d || !validDate(d.date)) { bad(`data inválida em «date»: ${d && d.date}`); continue; }
    if (isFuture(d.date)) { bad(`data futura em «date»: ${d.date}`); continue; }
    if (!Array.isArray(d.c) || !Array.isArray(d.i) || d.c.length !== d.i.length) { bad('leituras inválidas'); continue; }
    if (!OK_LENGTHS.includes(d.c.length)) { bad(`dia incompleto (${d.c.length} leituras)`); continue; }
    const nums = [...d.c, ...d.i];
    if (!nums.every(v => typeof v === 'number' && isFinite(v) && v >= 0 && v < 100)) { bad('valores inválidos'); continue; }
    valid.push({ date: d.date, c: d.c, i: d.i, s: d.s === 'R' ? 'R' : 'E' });
  }

  // Dedupe intra-pedido por chave natural (date): igual colapsa (same),
  // diferente é conflito explícito e esse dia não é escrito.
  const byDate = new Map();
  for (const d of valid) {
    const prev = byDate.get(d.date);
    if (!prev) { byDate.set(d.date, d); continue; }
    if (prev.s === d.s && same(prev.c, d.c) && same(prev.i, d.i)) out.same++;
    else { prev.conflict = true; out.rejected.push({ date: d.date, reason: 'duplicado diferente no mesmo pedido' }); }
  }
  const deduped = [...byDate.values()].filter(d => !d.conflict);
  valid.length = 0; valid.push(...deduped);

  try {
    const r = db.redis();
    return await withLock(r, 'lock:upload', async () => {
    const existing = valid.length ? await r.mget(...valid.map(d => 'eredes:day:' + d.date)) : [];
    const pending = [];
    let writes = 0;
    valid.forEach((d, idx) => {
      const ex = existing[idx];
      if (!ex) out.added++;
      else if (ex.s === 'R' && d.s === 'E') { out.kept++; return; } // nunca trocar dados reais por estimados
      else if (same(ex.c, d.c) && same(ex.i, d.i) && ex.s === d.s) { out.same++; return; }
      else out.updated++; // valores diferentes, ou o mesmo dia que passou de estimado a real
      pending.push(d);
      writes++;
    });
    // N150-fix4 (N172): upload também é mutação auditada, com a mesma
    // intenção/retry reparador das outras escritas.
    const fingerprint = JSON.stringify([...valid].sort((a, b) => a.date < b.date ? -1 : 1));
    const pend = writes ? await auditBegin(r, 'upload', 'eredes', String(writes), fingerprint) : null;
    if (writes) {
      if (typeof r.eval === 'function') {
        // Escrita atómica Lua: dias + índice numa só operação.
        await r.eval(`for i = 1, #ARGV do local d = cjson.decode(ARGV[i])
          redis.call('SET', 'eredes:day:' .. d.date, ARGV[i])
          redis.call('ZADD', 'eredes:days', tonumber((d.date:gsub('-', ''))), d.date) end return #ARGV`,
          [], pending.map(d => JSON.stringify(d)));
      } else {
        const pipe = r.pipeline();
        for (const d of pending) { pipe.set('eredes:day:' + d.date, d); pipe.zadd('eredes:days', { score: Number(d.date.replace(/-/g, '')), member: d.date }); }
        await pipe.exec();
      }
    }
    if (pend) await auditFinish(r, pend);
    else await auditRepair(r, 'upload', 'eredes', fingerprint);
    return res.status(200).json(out);
    });
  } catch (e) {
    return internal(req, res, e);
  }
};
module.exports = wrap(handler);
