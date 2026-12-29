// N150: auditoria create/update/delete/restore/migrate/import, sem segredos.
// Só em mutações reais: repetição idempotente (same) não audita outra vez.
// N150-fix (N172): auditoria separada dos dados — escrita atómica
// (entrada + índice), exportada com a chave para fusão idempotente no
// import sem apagar nem falsificar entradas existentes.
// N150-fix2 (N172 parcial): append-only na prática — escrita com NX
// (nunca sobrescreve uma entrada existente; colisão de chave gera outra),
// entradas vindas de import marcadas `imported: true` para nunca se
// confundirem com entradas geradas localmente, e reparação de entradas
// órfãs (chave sem membro no índice) ao fundir no import.
// N150-fix3 (N172 parcial, mutação): leitura de integridade — membro do
// índice sem valor não é omitido em silêncio (export falha fechado em
// vez de entregar histórico incompleto como completo) e órfãs fora do
// índice são incluídas na leitura via scan, para não ficarem escondidas.
const crypto = require('crypto');

// Núcleo comparável de uma entrada (sem proveniência): o mesmo facto
// auditado localmente ou vindo de backup é o mesmo núcleo.
const auditCore = e => ({ at: e.at, action: e.action, entity: e.entity, id: String(e.id) });

// Grava entrada + índice sem sobrescrever: devolve true se gravou,
// false se a chave já existia (conteúdo intacto, índice reparado se a
// entrada existente for o mesmo núcleo — órfã volta a ser visível).
async function putAuditEntry(r, key, entry) {
  if (typeof r.eval === 'function') {
    const n = await r.eval(
      "if redis.call('SET', KEYS[1], ARGV[1], 'NX') then redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3]); return 1 end; " +
      "local cur = redis.call('GET', KEYS[1]); if cur then local ok, e = pcall(cjson.decode, cur); " +
      "if ok and e.at == ARGV[4] and e.action == ARGV[5] and e.entity == ARGV[6] and tostring(e.id) == ARGV[7] " +
      "then redis.call('ZADD', KEYS[2], ARGV[2], ARGV[3]); return 2 end end; return 0",
      ['audit:' + key, 'audit:log'],
      [JSON.stringify(entry), Date.parse(entry.at), key, entry.at, entry.action, entry.entity, String(entry.id)]);
    return Number(n) > 0;
  }
  const res = await r.set('audit:' + key, entry, { nx: true });
  if (res === null) { // já existia: não sobrescrever; reparar índice se órfã do mesmo núcleo
    const ex = await r.get('audit:' + key);
    const same = ex && JSON.stringify(auditCore(ex)) === JSON.stringify(auditCore(entry));
    if (same) await r.zadd('audit:log', { score: Date.parse(entry.at), member: key });
    return same;
  }
  await r.zadd('audit:log', { score: Date.parse(entry.at), member: key });
  return true;
}

async function audit(r, action, entity, id) {
  const at = new Date().toISOString();
  const entry = { at, action, entity, id: String(id) }; // local: sem marca imported
  for (let i = 0; i < 5; i++) {
    if (await putAuditEntry(r, crypto.randomUUID(), entry)) return entry;
  }
  throw new Error('auditoria: colisão de chave repetida');
}
const validEntry = e => e && typeof e === 'object' && !Array.isArray(e) &&
  typeof e.at === 'string' && isFinite(Date.parse(e.at)) &&
  typeof e.action === 'string' && typeof e.entity === 'string' &&
  (typeof e.id === 'string' || typeof e.id === 'number');

// Estado completo da auditoria: entradas visíveis no índice, órfãs
// (valor sem membro, de escrita interrompida) encontradas por scan e
// membros sem valor. Nada é escondido: órfã entra na leitura (o import
// repara o índice); membro sem valor é reportado em missingKeys e, em
// modo strict (export), faz falhar fechado em vez de omitir em silêncio
// uma entrada do histórico apresentado como completo.
async function auditState(r, { strict = false } = {}) {
  const ids = await r.zrange('audit:log', 0, -1);
  const rows = ids.length ? await r.mget(...ids.map(i => 'audit:' + i)) : [];
  const entries = [], missingKeys = [];
  rows.forEach((row, i) => {
    if (validEntry(row)) entries.push({ ...row, key: ids[i] });
    else missingKeys.push(ids[i]); // sem valor ou valor inválido
  });
  if (strict && missingKeys.length)
    throw new Error(`auditoria incompleta: ${missingKeys.length} entrada(s) do índice sem valor`);
  if (typeof r.scan === 'function') {
    const indexed = new Set(ids), seen = new Set();
    let cursor = '0';
    do {
      const [next, keys] = await r.scan(cursor, { match: 'audit:*', count: 100 });
      cursor = String(next);
      for (const k of keys || []) {
        if (k === 'audit:log' || seen.has(k)) continue;
        seen.add(k);
        const key = k.slice('audit:'.length);
        if (indexed.has(key)) continue;
        const row = await r.get(k);
        if (!validEntry(row)) throw new Error('auditoria incompleta: entrada órfã inválida');
        entries.push({ ...row, key });
      }
    } while (cursor !== '0');
  }
  return { entries, indexedKeys: new Set(ids), missingKeys };
}
async function auditEntries(r, opts) {
  return (await auditState(r, opts)).entries;
}
// N150-fix4 (N172 parcial, retry reparador): intenção de auditoria
// gravada ANTES da mutação de dados, fora do índice/histórico (prefixo
// «audit-pending:» não entra no scan «audit:*» do export). Se a
// infraestrutura falhar entre os dados e a auditoria (500 visível), a
// repetição idempotente encontra a intenção e conclui a auditoria em
// falta — uma só vez, sem duplicar nem mutar entradas existentes.
// N150-fix5 (N172, opId único): cada operação tem opId próprio na
// intenção («audit-pending:<opId>», entrada final «op:<opId>»). A
// chave determinística anterior (operação+estado alvo) fazia duas
// operações distintas legítimas sobre o mesmo alvo/estado colidirem
// na mesma intenção/entrada: a segunda mutação ficava sem rasto
// próprio ou consumia a intenção da primeira. O fingerprint fica
// guardado na intenção só para o retry idempotente encontrar as
// intenções pendentes dessa operação+estado e reparar cada uma;
// intenções de operações distintas coexistem e nenhuma consome outra.
const fingerprintHash = (action, entity, fingerprint) =>
  crypto.createHash('sha256')
    .update(action + '|' + entity + '|' + fingerprint).digest('hex');
const PENDING_INDEX = 'audit-pending:log';
async function auditBegin(r, action, entity, id, fingerprint) {
  const entry = { at: new Date().toISOString(), action, entity, id: String(id) };
  const fp = fingerprintHash(action, entity, fingerprint);
  for (let i = 0; i < 5; i++) {
    const opId = crypto.randomUUID();
    const key = 'audit-pending:' + opId;
    const res = await r.set(key, { ...entry, opId, fp }, { nx: true });
    if (res !== null) {
      await r.zadd(PENDING_INDEX, { score: Date.parse(entry.at), member: opId });
      return { key, opId, entry };
    }
  }
  throw new Error('auditoria: colisão de opId repetida');
}
async function auditFinish(r, pend) {
  const opId = pend.opId || pend.key.slice('audit-pending:'.length); // pendente legado fix4
  const ok = await putAuditEntry(r, 'op:' + opId, pend.entry);
  if (!ok) throw new Error('auditoria: chave de operação ocupada por outra entrada');
  await r.del(pend.key);
  if (pend.opId) await r.zrem(PENDING_INDEX, pend.opId);
  // N154-2: toda a mutação real passa por aqui (upload, fatura,
  // excedente, import, delete/restore, migração): incrementar a
  // versão invalida a cache de estado mesmo dentro do TTL. Falha
  // aqui não desfaz a mutação já auditada; a cache expira pelo TTL
  // e vem rotulada com a idade.
  try { if (typeof r.incr === 'function') await r.incr('status:version'); } catch (e) { /* TTL cobre */ }
}
// Intenções pendentes visíveis: índice próprio + scan (apanha intenção
// gravada antes de o índice ser atualizado, e pendentes legados fix4
// com chave determinística). Sem scan, o índice chega.
async function pendingIntentions(r) {
  const byKey = new Map();
  const opIds = await r.zrange(PENDING_INDEX, 0, -1);
  if (opIds.length) {
    const rows = await r.mget(...opIds.map(i => 'audit-pending:' + i));
    rows.forEach((row, i) => {
      if (validEntry(row)) byKey.set('audit-pending:' + opIds[i], row);
      else r.zrem(PENDING_INDEX, opIds[i]).catch(() => {}); // membro sem valor: limpeza
    });
  }
  if (typeof r.scan === 'function') {
    let cursor = '0';
    do {
      const [next, keys] = await r.scan(cursor, { match: 'audit-pending:*', count: 100 });
      cursor = String(next);
      for (const k of keys || []) {
        if (k === PENDING_INDEX || byKey.has(k)) continue;
        const row = await r.get(k);
        if (validEntry(row)) byKey.set(k, row);
      }
    } while (cursor !== '0');
  }
  return byKey;
}
// Repetição idempotente (same/already): repara a auditoria de cada
// intenção pendente desta operação+estado (podem ser várias operações
// distintas que falharam); sem intenção, não audita nada.
async function auditRepair(r, action, entity, fingerprint) {
  const fp = fingerprintHash(action, entity, fingerprint);
  const legacyKey = 'audit-pending:' + fp; // intenção fix4 ainda pendente
  let repaired = false;
  for (const [key, row] of await pendingIntentions(r)) {
    const mine = key === legacyKey ||
      (row.fp === fp && row.action === action && row.entity === entity);
    if (!mine) continue;
    const { opId, fp: _fp, ...entry } = row;
    await auditFinish(r, { key, opId, entry });
    repaired = true;
  }
  return repaired;
}
module.exports = { audit, auditEntries, auditState, auditCore, putAuditEntry,
  auditBegin, auditFinish, auditRepair };
