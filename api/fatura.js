// Faturas da luz: só guarda números (período, kWh, valores), nunca nome, morada, NIF nem IBAN.
// Chave: fatura:AAAA-MM-DD (início do período) — gravar a mesma fatura outra vez não duplica.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { internal, sendError, wrap, safeValue } = require('../lib/errors');
const { withLock } = require('../lib/lock');
const { putRecord, softDeleteRecord, restoreRecord } = require('../lib/atomic');
const { auditBegin, auditFinish, auditRepair } = require('../lib/audit');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const { validDate, validPeriod } = require('../lib/dates');
const { reconcileFatura } = require('../lib/reconcile');
const NF = /^[A-Za-z0-9.\/ -]{0,40}$/;
const money = v => typeof v === 'number' && isFinite(v) && v >= -100000 && v <= 100000;

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  try {
    const r = db.redis();
    if (req.method !== 'GET' && !validate(req, res)) return; // inválido: 400 sem tocar Redis/lock
    if (req.method === 'GET') return await handle(req, res, r); // N150: GET nunca escreve
    return await withLock(r, 'lock:faturas', () => handle(req, res, r));
  } catch (e) {
    return internal(req, res, e);
  }
};

async function handle(req, res, r) {
    const rowsOf = async index => {
      const ids = await r.zrange(index, 0, -1);
      return ids.length ? (await r.mget(...ids.map(i => 'fatura:' + i))).filter(Boolean) : [];
    };
    const all = async () => (await rowsOf('faturas')).filter(row => row.manual !== true && !row.deletedAt);

    if (req.method === 'GET') {
      const rows = await rowsOf('faturas');
      // N150-fix2 (N173 parcial): manual restaurado pelo utilizador fica
      // visível em manualRestored e deixa de contar como pendente —
      // a UI não volta a disparar a migração nem o re-arquiva em ciclo.
      const pendingManual = rows.filter(row => row.manual === true && !row.deletedAt && !row.manualRestored).length;
      const manualRestored = rows.filter(row => row.manual === true && !row.deletedAt && row.manualRestored);
      // N150-fix (N173): apagados visíveis para restore na UI/API,
      // incluindo manuais arquivados pela migração.
      const deleted = (await rowsOf('faturas:deleted')).filter(row => row.deletedAt);
      return res.status(200).json({ faturas: rows.filter(row => row.manual !== true && !row.deletedAt), deleted, manualRestored, removedManual: 0, pendingManual });
    }

    // N150: migração única versionada/idempotente das faturas «manuais» v1.9,
    // explícita (POST), recuperável (soft-delete) e repetível após interrupção.
    if (req.method === 'POST' && req.query.action === 'migrate') {
      // Pendentes arquivam sempre (mesmo com marcador: manual importado
      // depois da migração não fica pendente/invisível para sempre);
      // restaurados pelo utilizador nunca são re-arquivados.
      const pending = (await rowsOf('faturas'))
        .filter(row => row.manual === true && !row.deletedAt && !row.manualRestored);
      if (!pending.length && await r.get('migration:fatura-manual-v1')) {
        await auditRepair(r, 'migrate', 'fatura', 'manual-v1'); // retry repara auditoria em falta
        return res.status(200).json({ status: 'same', migrated: 0 });
      }
      const pend = pending.length
        ? await auditBegin(r, 'migrate', 'fatura', 'manual-v1:' + pending.length, 'manual-v1') : null;
      let migrated = 0;
      for (const row of pending) {
        await softDeleteRecord(r, 'fatura:' + row.ini,
          { ...row, deletedAt: new Date().toISOString(), motivo: 'migracao-manual-v1' },
          'faturas', 'faturas:deleted', row.ini, Number(row.ini.replace(/-/g, '')));
        migrated++;
      }
      const already = (await rowsOf('faturas:deleted')).filter(row => row.manual === true).length;
      await r.set('migration:fatura-manual-v1', { version: 1, at: new Date().toISOString(), count: already });
      if (pend) await auditFinish(r, pend);
      else await auditRepair(r, 'migrate', 'fatura', 'manual-v1');
      return res.status(200).json({ status: 'migrated', migrated });
    }

    if (req.method === 'POST' && req.query.action === 'restore') {
      const ini = (req.body && req.body.ini) || req.query.ini;
      const row = await r.get('fatura:' + ini);
      if (!row) return sendError(req, res, 404, 'not_found', 'Fatura não encontrada.')
      if (!row.deletedAt) {
        await auditRepair(r, 'restore', 'fatura', JSON.stringify(row));
        if (row.manual === true)
          await auditRepair(r, 'restore', 'fatura', JSON.stringify({ ...row, manualRestored: true }));
        return res.status(200).json({ status: 'same' });
      }
      const { deletedAt, motivo, ...rest } = row;
      // Manual arquivado restaurado: marcado para ficar visível e fora
      // da migração (sem ciclo arquivar/restaurar).
      const rec = rest.manual === true ? { ...rest, manualRestored: true } : rest;
      const pend = await auditBegin(r, 'restore', 'fatura', ini, JSON.stringify(rec));
      await restoreRecord(r, 'fatura:' + ini, rec, 'faturas', 'faturas:deleted', ini, Number(ini.replace(/-/g, '')));
      await auditFinish(r, pend);
      return res.status(200).json({ status: 'restored' });
    }

    if (req.method === 'POST') {
      const b = req.body || {};
      // datas de fatura futuras: decisão pendente (N148 §18) — não rejeitar por futuro aqui.
      if (!validPeriod(b.ini, b.fim, 400)) {
        const campo = !validDate(b.ini) ? `ini: ${safeValue(b.ini)}` : !validDate(b.fim) ? `fim: ${safeValue(b.fim)}` : `ini/fim: ${safeValue(b.ini)} a ${safeValue(b.fim)}`;
        return sendError(req, res, 400, 'validation_error', `Período inválido (${campo}).`)
      }
      for (const k of ['kwh', 'en', 'pot', 'tax', 'iva', 'total']) {
        if (!money(b[k])) return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
      }
      const outra = (await all()).find(f => f.ini !== b.ini && f.ini <= b.fim && f.fim >= b.ini);
      if (outra) return sendError(req, res, 409, 'conflict', 'Conflito com registos existentes.')
      if (!NF.test(b.nf || '')) return sendError(req, res, 400, 'validation_error', 'Número de fatura inválido.')
      const rec = { ini: b.ini, fim: b.fim, nf: b.nf || '', kwh: b.kwh, en: b.en, pot: b.pot, tax: b.tax, iva: b.iva, total: b.total };
      const recon = reconcileFatura(b);
      if (!recon.reconciled) rec.reconciliacao = { divergencia: recon.divergence, tolerancia: recon.tolerance, confirmado: true };
      const existed = await r.get('fatura:' + b.ini);
      const { deletedAt, motivo, ...existedClean } = existed || {};
      if (existed && !deletedAt && JSON.stringify(existed) === JSON.stringify(rec)) {
        for (const a of ['create', 'update', 'restore'])
          await auditRepair(r, a, 'fatura', JSON.stringify(rec)); // retry repara a que faltar
        return res.status(200).json({ status: 'same' });
      }
      if (existed && deletedAt) {
        const pend = await auditBegin(r,
          JSON.stringify(existedClean) === JSON.stringify(rec) ? 'restore' : 'update',
          'fatura', b.ini, JSON.stringify(rec));
        await restoreRecord(r, 'fatura:' + b.ini, rec, 'faturas', 'faturas:deleted', b.ini, Number(b.ini.replace(/-/g, '')));
        await auditFinish(r, pend);
        return res.status(200).json({ status: 'restored' });
      }
      const pend = await auditBegin(r, existed ? 'update' : 'create', 'fatura', b.ini, JSON.stringify(rec));
      await putRecord(r, 'fatura:' + b.ini, rec, 'faturas', Number(b.ini.replace(/-/g, '')), b.ini);
      await auditFinish(r, pend);
      return res.status(200).json({ status: existed ? 'updated' : 'added' });
    }

    if (req.method === 'DELETE') {
      const ini = req.query.ini;
      if (!DATE.test(ini || '')) return sendError(req, res, 400, 'validation_error', `Data inválida (ini: ${safeValue(ini)}).`)
      const row = await r.get('fatura:' + ini);
      if (!row || row.deletedAt) {
        await auditRepair(r, 'delete', 'fatura', ini); // retry repara auditoria em falta
        return res.status(200).json({ deleted: true, already: true }); // idempotente
      }
      const motivo = String(req.query.motivo || 'manual').slice(0, 80);
      const pend = await auditBegin(r, 'delete', 'fatura', ini, ini);
      await softDeleteRecord(r, 'fatura:' + ini, { ...row, deletedAt: new Date().toISOString(), motivo },
        'faturas', 'faturas:deleted', ini, Number(ini.replace(/-/g, '')));
      await auditFinish(r, pend);
      return res.status(200).json({ deleted: true, recoverable: true });
    }
    return sendError(req, res, 405, 'method_not_allowed', 'Método não suportado.')
}

function validate(req, res) {
  if (req.method === 'DELETE') {
    if (!DATE.test(req.query.ini || '')) { sendError(req, res, 400, 'validation_error', `Data inválida (ini: ${safeValue(req.query.ini)}).`); return false; }
    return true;
  }
  if (req.method !== 'POST') return true;
  if (req.query.action === 'migrate') return true;
  if (req.query.action === 'restore') {
    const ini = (req.body && req.body.ini) || req.query.ini;
    if (!DATE.test(ini || '')) { sendError(req, res, 400, 'validation_error', `Data inválida (ini: ${safeValue(ini)}).`); return false; }
    return true;
  }
  const b = req.body || {};
  if (!validPeriod(b.ini, b.fim, 400)) {
    const campo = !validDate(b.ini) ? `ini: ${safeValue(b.ini)}` : !validDate(b.fim) ? `fim: ${safeValue(b.fim)}` : `ini/fim: ${safeValue(b.ini)} a ${safeValue(b.fim)}`;
    sendError(req, res, 400, 'validation_error', `Período inválido (${campo}).`); return false;
  }
  for (const k of ['kwh', 'en', 'pot', 'tax', 'iva', 'total']) {
    if (!money(b[k])) { sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.'); return false; }
  }
  const recon = reconcileFatura(b);
  if (!recon.reconciled && b.confirmDivergence !== true) {
    sendError(req, res, 409, 'needs_confirmation', `Parcelas divergem do total em ${recon.divergence} € (tolerância ${recon.tolerance} €). Confirme para guardar.`, null, null, { needsConfirmation: true, reconciliacao: recon });
    return false;
  }
  if (!NF.test(b.nf || '')) { sendError(req, res, 400, 'validation_error', 'Número de fatura inválido.'); return false; }
  return true;
}
module.exports = wrap(handler);
