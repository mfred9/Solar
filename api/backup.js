// N150: exportação completa JSON (schema/versão/checksum) e importação
// idempotente com validação prévia — conflito não escreve nada parcial.
// N150-fix (N170–N172): export/import sob os mesmos locks das escritas
// (snapshot consistente, sem corrida); validação de cada registo como nas
// APIs, duplicados internos explícitos, sobreposições rejeitadas;
// auditoria separada — o import funde o histórico exportado sem apagar
// nem falsificar entradas existentes e audita só o que importou.
// N150-fix2 (N172 parcial): entradas importadas marcadas imported:true
// (nunca passam por locais), instante futuro rejeitado, escrita NX
// append-only e reparação de órfãs fora do índice.
// N150-fix3 (N172 parcial, mutação): fusão por chave explícita sem
// supressão por conteúdo (entrada distinta com o mesmo núcleo não é
// descartada em silêncio), instante canónico (formato variante do
// mesmo facto não duplica histórico) e export de integridade (órfãs
// incluídas; membro sem valor falha fechado, nunca omitido).
// Purga/retenção/encriptação/local: decisões do Fred (§18), não implementadas.
const crypto = require('crypto');
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { internal, sendError, wrap } = require('../lib/errors');
const { withLocks, DATA_LOCKS } = require('../lib/lock');
const { putRecord, softDeleteRecord } = require('../lib/atomic');
const { auditBegin, auditFinish, auditRepair, auditEntries, auditState, auditCore, putAuditEntry } = require('../lib/audit');
const { buildExport, verifyExport, canonical } = require('../lib/backup');
const { validDate, validPeriod, isFuture } = require('../lib/dates');

const COLLECTIONS = [
  { name: 'faturas', index: 'faturas', trash: 'faturas:deleted', prefix: 'fatura:', id: r => r.ini, score: r => Number(r.ini.replace(/-/g, '')) },
  { name: 'excedentes', index: 'excedentes', trash: 'excedentes:deleted', prefix: 'excedente:', id: r => r.nf, score: r => Number(r.data.replace(/-/g, '')) },
  { name: 'eredesDays', index: 'eredes:days', trash: null, prefix: 'eredes:day:', id: r => r.date, score: r => Number(r.date.replace(/-/g, '')) },
];
const NF_FAT = /^[A-Za-z0-9.\/ -]{0,40}$/, NF_EXC = /^[A-Za-z0-9.\/ -]{1,40}$/;
const money = v => typeof v === 'number' && isFinite(v) && v >= -100000 && v <= 100000;
const num = (v, max) => typeof v === 'number' && isFinite(v) && v >= 0 && v <= max;
const OK_LENGTHS = [92, 96, 100];

async function rowsOf(r, c, index) {
  const ids = await r.zrange(index, 0, -1);
  return ids.length ? (await r.mget(...ids.map(i => c.prefix + i))).filter(Boolean) : [];
}
async function collect(r) {
  const data = {};
  for (const c of COLLECTIONS) {
    data[c.name] = await rowsOf(r, c, c.index);
    if (c.trash) data[c.name].push(...await rowsOf(r, c, c.trash)); // apagados incluídos: restore no round-trip
  }
  data.audit = await auditEntries(r, { strict: true }); // incompleta: falha, não omite
  return data;
}

// Validação + normalização para a forma canónica das APIs. Devolve o
// registo limpo ou null se inválido. Campos extra são descartados
// (exceto legados «manuais», preservados como estão).
function deletedPart(rec, trash) {
  if (rec.deletedAt === undefined && rec.motivo === undefined) return {};
  if (!trash) return null; // eredesDays não tem soft-delete
  if (typeof rec.deletedAt !== 'string' || !isFinite(Date.parse(rec.deletedAt))) return null;
  if (rec.motivo !== undefined && (typeof rec.motivo !== 'string' || rec.motivo.length > 80)) return null;
  return { deletedAt: rec.deletedAt, ...(rec.motivo !== undefined ? { motivo: rec.motivo } : {}) };
}
function normalize(c, rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  const del = deletedPart(rec, c.trash);
  if (!del) return null;
  if (c.name === 'faturas') {
    if (!validPeriod(rec.ini, rec.fim, 400)) return null;
    if (rec.manual === true) {
      for (const k of ['kwh', 'total']) if (rec[k] !== undefined && !money(rec[k])) return null;
      return { ...rec, ...del };
    }
    if (rec.manual !== undefined && rec.manual !== false) return null;
    if (!NF_FAT.test(rec.nf || '')) return null;
    for (const k of ['kwh', 'en', 'pot', 'tax', 'iva', 'total']) if (!money(rec[k])) return null;
    return { ini: rec.ini, fim: rec.fim, nf: rec.nf || '', kwh: rec.kwh, en: rec.en,
      pot: rec.pot, tax: rec.tax, iva: rec.iva, total: rec.total, ...del };
  }
  if (c.name === 'excedentes') {
    if (!NF_EXC.test(rec.nf || '') || !validDate(rec.data)) return null;
    if (!Array.isArray(rec.lines) || !rec.lines.length || rec.lines.length > 60) return null;
    const lines = [];
    for (const l of rec.lines) {
      if (!l || !validPeriod(l.ini, l.fim, 400) || !num(l.kwh, 1e6) || !num(l.p, 10) || !num(l.v, 1e5)) return null;
      lines.push({ ini: l.ini, fim: l.fim, kwh: l.kwh, p: l.p, v: l.v });
    }
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++)
      if (lines[i].ini <= lines[j].fim && lines[i].fim >= lines[j].ini) return null; // linhas sobrepostas
    const kwh = +lines.reduce((s, l) => s + l.kwh, 0).toFixed(2);
    const total = +lines.reduce((s, l) => s + l.v, 0).toFixed(2);
    if ((rec.kwh !== undefined && rec.kwh !== kwh) || (rec.total !== undefined && rec.total !== total)) return null;
    return { nf: rec.nf, data: rec.data, lines, kwh, total, ...del };
  }
  // eredesDays: mesmas regras do upload (dia completo, sem futuro)
  if (!validDate(rec.date) || isFuture(rec.date)) return null;
  if (!Array.isArray(rec.c) || !Array.isArray(rec.i) || rec.c.length !== rec.i.length) return null;
  if (!OK_LENGTHS.includes(rec.c.length)) return null;
  if (![...rec.c, ...rec.i].every(v => typeof v === 'number' && isFinite(v) && v >= 0 && v < 100)) return null;
  if (rec.s !== undefined && rec.s !== 'R' && rec.s !== 'E') return null;
  return { date: rec.date, c: rec.c, i: rec.i, s: rec.s || 'E' };
}

// Sobreposição de períodos ativos (como nas APIs: apagados/manuais fora).
const activeFat = r => !r.deletedAt && r.manual !== true;
const activeExc = r => !r.deletedAt;
function overlapsInFile(data) {
  const fat = data.faturas.filter(activeFat);
  for (let i = 0; i < fat.length; i++) for (let j = i + 1; j < fat.length; j++)
    if (fat[i].ini <= fat[j].fim && fat[i].fim >= fat[j].ini) return `faturas:${fat[i].ini}/${fat[j].ini}`;
  const exc = data.excedentes.filter(activeExc);
  for (let i = 0; i < exc.length; i++) for (let j = i + 1; j < exc.length; j++)
    for (const a of exc[i].lines) for (const b of exc[j].lines)
      if (a.ini <= b.fim && a.fim >= b.ini) return `excedentes:${exc[i].nf}/${exc[j].nf}`;
  return null;
}

const AUDIT_ACTIONS = ['create', 'update', 'delete', 'restore', 'migrate', 'import', 'upload'];
const AUDIT_ENTITIES = ['fatura', 'excedente', 'backup', 'eredes'];
function normalizeAudit(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (typeof e.at !== 'string' || !isFinite(Date.parse(e.at))) return null;
  // Auditoria é registo do passado: instante futuro (além de desvio de
  // relógio de 24h) é falsificação da linha do tempo, não histórico.
  if (Date.parse(e.at) > Date.now() + 24 * 3600 * 1000) return null;
  if (!AUDIT_ACTIONS.includes(e.action) || !AUDIT_ENTITIES.includes(e.entity)) return null;
  if (typeof e.id !== 'string' || !e.id || e.id.length > 80) return null;
  if (e.key !== undefined && (typeof e.key !== 'string' || !/^[A-Za-z0-9:_-]{1,80}$/.test(e.key) || e.key === 'log')) return null;
  if (e.imported !== undefined && typeof e.imported !== 'boolean') return null;
  // N172: proveniência forçada — entrada vinda de ficheiro fica sempre
  // marcada imported, mesmo que o ficheiro a apresente como local; só
  // audit() local cria entradas sem marca. Comparações usam o núcleo.
  // Instante canónico: o mesmo facto com formato variante (offset,
  // sem milissegundos) é o mesmo núcleo, não uma entrada duplicada.
  const core = { at: new Date(Date.parse(e.at)).toISOString(), action: e.action, entity: e.entity, id: e.id };
  const entry = { ...core, imported: true };
  // Backups antigos sem chave: chave determinística pelo conteúdo.
  const key = e.key || 'imp:' + crypto.createHash('sha256').update(canonical(core)).digest('hex').slice(0, 32);
  return { key, entry, core, explicitKey: e.key !== undefined };
}

const handler = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  try {
    const r = db.redis();
    // Export sob os locks das escritas: snapshot consistente entre
    // coleções/auditoria (o GET em si nunca escreve dados).
    if (req.method === 'GET')
      return await withLocks(r, DATA_LOCKS, async () => res.status(200).json(buildExport(await collect(r))));
    if (req.method !== 'POST') return sendError(req, res, 405, 'method_not_allowed', 'Método não suportado.')
    const err = verifyExport(req.body);
    if (err) return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')

    // Validação completa antes do lock: inválido não toca Redis/lock.
    const data = { faturas: [], excedentes: [], eredesDays: [], audit: [] };
    let duplicates = 0;
    for (const c of COLLECTIONS) {
      const seen = new Map();
      for (const raw of req.body.data[c.name]) {
        const rec = normalize(c, raw);
        if (!rec) return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
        const id = c.id(rec), prev = seen.get(id);
        if (prev) {
          if (canonical(prev) === canonical(rec)) { duplicates++; continue; } // duplicado igual: colapsa explícito
          return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
        }
        seen.set(id, rec); data[c.name].push(rec);
      }
    }
    const overlap = overlapsInFile(data);
    if (overlap) return sendError(req, res, 400, 'validation_error', 'Pedido inválido. Verifique os valores.')
    const seenAudit = new Map();
    for (const raw of req.body.data.audit || []) {
      const a = normalizeAudit(raw);
      if (!a) return sendError(req, res, 400, 'validation_error', 'Entrada de auditoria inválida no backup. Nada foi escrito.')
      const prev = seenAudit.get(a.key);
      if (prev) {
        if (canonical(prev.core) === canonical(a.core)) { duplicates++; continue; }
        return sendError(req, res, 400, 'validation_error', 'Auditoria duplicada diferente no backup. Nada foi escrito.')
      }
      seenAudit.set(a.key, a); data.audit.push(a);
    }

    return await withLocks(r, DATA_LOCKS, async () => {
      const plan = [], conflicts = [];
      for (const c of COLLECTIONS) for (const rec of data[c.name]) {
        const key = c.prefix + c.id(rec);
        const ex = await r.get(key);
        if (!ex) plan.push([c, key, rec]);
        else if (canonical(ex) !== canonical(rec)) conflicts.push(`${c.name}:${c.id(rec)}`);
      }
      // Sobreposição com registos ativos existentes (outro id), como nas APIs.
      const exFat = (await rowsOf(r, COLLECTIONS[0], 'faturas')).filter(activeFat);
      for (const rec of data.faturas.filter(activeFat))
        if (exFat.some(f => f.ini !== rec.ini && f.ini <= rec.fim && f.fim >= rec.ini))
          conflicts.push(`faturas:${rec.ini} sobrepõe existente`);
      const exExc = (await rowsOf(r, COLLECTIONS[1], 'excedentes')).filter(activeExc);
      for (const rec of data.excedentes.filter(activeExc))
        if (exExc.some(o => o.nf !== rec.nf && o.lines.some(a => rec.lines.some(b => b.ini <= a.fim && b.fim >= a.ini))))
          conflicts.push(`excedentes:${rec.nf} sobrepõe existente`);
      // Auditoria separada/append-only: fundir sem apagar, sobrescrever
      // nem falsificar — chave existente com núcleo diferente é
      // conflito; mesmo núcleo já visível é no-op (reimport do próprio
      // backup continua same, proveniência não cria conflito); órfã
      // (chave sem membro no índice) é reparada para voltar ao export.
      const state = await auditState(r);
      const existingContent = new Set(state.entries.map(e => canonical(auditCore(e))));
      const auditPlan = [];
      for (const a of data.audit) {
        const ex = await r.get('audit:' + a.key);
        if (ex) {
          if (canonical(auditCore(ex)) !== canonical(a.core)) conflicts.push(`audit:${a.key}`);
          else if (!state.indexedKeys.has(a.key)) auditPlan.push(a); // reparação de órfã
        }
        // Chave explícita ausente funde sempre: entrada distinta com o
        // mesmo núcleo de outra existente não é suprimida em silêncio.
        // Só backups antigos sem chave deduplicam por conteúdo (a
        // chave determinística não identifica a entrada original).
        else if (a.explicitKey || !existingContent.has(canonical(a.core))) auditPlan.push(a);
      }
      if (conflicts.length)
        return sendError(req, res, 409, 'conflict', 'Conflito com registos existentes.')
      // Intenção antes das escritas: falha a meio + retry do mesmo
      // ficheiro repara a auditoria do import (contagem original).
      const pend = (plan.length || auditPlan.length)
        ? await auditBegin(r, 'import', 'backup', String(plan.length), canonical(data)) : null;
      for (const [c, key, rec] of plan) {
        if (rec.deletedAt && c.trash)
          await softDeleteRecord(r, key, rec, c.index, c.trash, c.id(rec), c.score(rec));
        else await putRecord(r, key, rec, c.index, c.score(rec), c.id(rec));
      }
      for (const a of auditPlan) await putAuditEntry(r, a.key, a.entry); // NX atómico, sem sobrescrever
      if (pend) await auditFinish(r, pend);
      else await auditRepair(r, 'import', 'backup', canonical(data));
      return res.status(200).json({
        status: plan.length || auditPlan.length ? 'imported' : 'same',
        imported: plan.length, auditImported: auditPlan.length, duplicates,
      });
    });
  } catch (e) {
    return internal(req, res, e);
  }
};
module.exports = wrap(handler);
