// Faturas de venda do excedente (autofaturação): guarda só números (nº, data, períodos, kWh, preços, valores).
// Chave: excedente:<nº da fatura> — gravar a mesma fatura outra vez não duplica.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { internal, sendError, wrap, safeValue } = require('../lib/errors');
const { withLock } = require('../lib/lock');
const { putRecord, softDeleteRecord, restoreRecord } = require('../lib/atomic');
const { auditBegin, auditFinish, auditRepair } = require('../lib/audit');

const { validDate, validPeriod } = require('../lib/dates');
const { reconcileExcedente } = require('../lib/reconcile');
const NF = /^[A-Za-z0-9.\/ -]{1,40}$/;
const num = (v, max) => typeof v === 'number' && isFinite(v) && v >= 0 && v <= max;

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  try {
    const r = db.redis();
    if (req.method !== 'GET' && !validate(req, res)) return; // inválido: 400 sem tocar Redis/lock
    if (req.method !== 'GET') return await withLock(r, 'lock:excedentes', () => handle(req, res, r));
    return await handle(req, res, r);
  } catch (e) {
    return internal(req, res, e);
  }
};

async function handle(req, res, r) {
    const all = async () => {
      const ids = await r.zrange('excedentes', 0, -1);
      const rows = ids.length ? await r.mget(...ids.map(i => 'excedente:' + i)) : [];
      return rows.filter(row => row && !row.deletedAt);
    };

    if (req.method === 'GET') {
      // N150-fix (N173): apagados visíveis para restore na UI/API.
      const ids = await r.zrange('excedentes:deleted', 0, -1);
      const rows = ids.length ? await r.mget(...ids.map(i => 'excedente:' + i)) : [];
      return res.status(200).json({ excedentes: await all(), deleted: rows.filter(row => row && row.deletedAt) });
    }

    if (req.method === 'POST' && req.query.action === 'restore') {
      const nf = (req.body && req.body.nf) || req.query.nf;
      const row = await r.get('excedente:' + nf);
      if (!row) return sendError(req, res, 404, 'not_found', 'Fatura de venda não encontrada.')
      if (!row.deletedAt) {
        await auditRepair(r, 'restore', 'excedente', JSON.stringify(row));
        return res.status(200).json({ status: 'same' });
      }
      const { deletedAt, motivo, ...rec } = row;
      const pend = await auditBegin(r, 'restore', 'excedente', nf, JSON.stringify(rec));
      await restoreRecord(r, 'excedente:' + nf, rec, 'excedentes', 'excedentes:deleted', nf, Number(rec.data.replace(/-/g, '')));
      await auditFinish(r, pend);
      return res.status(200).json({ status: 'restored' });
    }

    if (req.method === 'POST') {
      const b = req.body || {};
      if (!NF.test(b.nf || '') || !validDate(b.data)) return sendError(req, res, 400, 'validation_error', `Número ou data da fatura inválidos (data: ${safeValue(b.data)}).`)
      if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 60) return sendError(req, res, 400, 'validation_error', 'Linhas inválidas.')
      for (const l of b.lines) {
        if (!l || !validPeriod(l.ini, l.fim, 400) || !num(l.kwh, 1e6) || !num(l.p, 10) || !num(l.v, 1e5)) {
          return sendError(req, res, 400, 'validation_error', `Há uma linha inválida (ini: ${safeValue(l && l.ini)}, fim: ${safeValue(l && l.fim)}, kWh, preço ou valor).`)
        }
      }
      const others = (await all()).filter(f => f.nf !== b.nf);
      for (const o of others) for (const a of o.lines) for (const l of b.lines) {
        if (l.ini <= a.fim && l.fim >= a.ini) {
          return sendError(req, res, 409, 'conflict', 'Conflito com registos existentes.')
        }
      }
      const lines = b.lines.map(l => ({ ini: l.ini, fim: l.fim, kwh: l.kwh, p: l.p, v: l.v }));
      const rec = { nf: b.nf, data: b.data, lines, kwh: +lines.reduce((s, l) => s + l.kwh, 0).toFixed(2), total: +lines.reduce((s, l) => s + l.v, 0).toFixed(2) };
      const recon = reconcileExcedente(lines);
      if (!recon.reconciled) rec.reconciliacao = { divergencia: recon.divergence, tolerancia: recon.tolerance, repetidas: recon.repeated, divergentes: recon.divergent, confirmado: true };
      const existed = await r.get('excedente:' + b.nf);
      const { deletedAt, motivo, ...existedClean } = existed || {};
      if (existed && !deletedAt && JSON.stringify(existed) === JSON.stringify(rec)) {
        for (const a of ['create', 'update', 'restore'])
          await auditRepair(r, a, 'excedente', JSON.stringify(rec)); // retry repara a que faltar
        return res.status(200).json({ status: 'same' });
      }
      if (existed && deletedAt) {
        const pend = await auditBegin(r,
          JSON.stringify(existedClean) === JSON.stringify(rec) ? 'restore' : 'update',
          'excedente', b.nf, JSON.stringify(rec));
        await restoreRecord(r, 'excedente:' + b.nf, rec, 'excedentes', 'excedentes:deleted', b.nf, Number(b.data.replace(/-/g, '')));
        await auditFinish(r, pend);
        return res.status(200).json({ status: 'restored' });
      }
      const pend = await auditBegin(r, existed ? 'update' : 'create', 'excedente', b.nf, JSON.stringify(rec));
      await putRecord(r, 'excedente:' + b.nf, rec, 'excedentes', Number(b.data.replace(/-/g, '')), b.nf);
      await auditFinish(r, pend);
      return res.status(200).json({ status: existed ? 'updated' : 'added' });
    }

    if (req.method === 'DELETE') {
      const nf = req.query.nf;
      if (!NF.test(nf || '')) return sendError(req, res, 400, 'validation_error', 'Número inválido.')
      const row = await r.get('excedente:' + nf);
      if (!row || row.deletedAt) {
        await auditRepair(r, 'delete', 'excedente', nf); // retry repara auditoria em falta
        return res.status(200).json({ deleted: true, already: true }); // idempotente
      }
      const motivo = String(req.query.motivo || 'manual').slice(0, 80);
      const pend = await auditBegin(r, 'delete', 'excedente', nf, nf);
      await softDeleteRecord(r, 'excedente:' + nf, { ...row, deletedAt: new Date().toISOString(), motivo },
        'excedentes', 'excedentes:deleted', nf, Number(row.data.replace(/-/g, '')));
      await auditFinish(r, pend);
      return res.status(200).json({ deleted: true, recoverable: true });
    }
    return sendError(req, res, 405, 'method_not_allowed', 'Método não suportado.')
}

function validate(req, res) {
  if (req.method === 'DELETE') {
    if (!NF.test(req.query.nf || '')) { sendError(req, res, 400, 'validation_error', 'Número inválido.'); return false; }
    return true;
  }
  if (req.method !== 'POST') return true;
  if (req.query.action === 'restore') {
    const nf = (req.body && req.body.nf) || req.query.nf;
    if (!NF.test(nf || '')) { sendError(req, res, 400, 'validation_error', 'Número inválido.'); return false; }
    return true;
  }
  const b = req.body || {};
  if (!NF.test(b.nf || '') || !validDate(b.data)) { sendError(req, res, 400, 'validation_error', `Número ou data da fatura inválidos (data: ${safeValue(b.data)}).`); return false; }
  if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 60) { sendError(req, res, 400, 'validation_error', 'Linhas inválidas.'); return false; }
  for (const l of b.lines) {
    if (!l || !validPeriod(l.ini, l.fim, 400) || !num(l.kwh, 1e6) || !num(l.p, 10) || !num(l.v, 1e5)) {
      sendError(req, res, 400, 'validation_error', `Há uma linha inválida (ini: ${safeValue(l && l.ini)}, fim: ${safeValue(l && l.fim)}, kWh, preço ou valor).`); return false;
    }
  }
  for (let i = 0; i < b.lines.length; i++) for (let j = i + 1; j < b.lines.length; j++) {
    const a = b.lines[i], c = b.lines[j];
    if (a.ini <= c.fim && a.fim >= c.ini) { sendError(req, res, 400, 'validation_error', 'Linhas duplicadas ou sobrepostas na mesma fatura.'); return false; }
  }
  const recon = reconcileExcedente(b.lines);
  if (!recon.reconciled && b.confirmDivergence !== true) {
    sendError(req, res, 409, 'needs_confirmation', `kWh×preço diverge do valor em ${recon.divergence} € (tolerância ${recon.tolerance} €) ou há linhas repetidas/ambíguas. Confirme para guardar.`, null, null, { needsConfirmation: true, reconciliacao: recon });
    return false;
  }
  return true;
}
module.exports = wrap(handler);
