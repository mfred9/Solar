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
// gravada ANTES da mutação de dados (chave determinística pela
// operação+estado alvo, fora do índice/histórico: prefixo
// «audit-pending:» não entra no scan «audit:*» do export). Se a
// infraestrutura falhar entre os dados e a auditoria (500 visível), a
// repetição idempotente encontra a intenção e conclui a auditoria em
// falta — uma só vez: a entrada final tem chave determinística
// «op:<hash>» e núcleo fixo da intenção, por isso repetir o finish
// (ex.: limpeza do pendente falhou) não duplica nem muta entradas.
const pendingKeyFor = (action, entity, fingerprint) =>
  'audit-pending:' + crypto.createHash('sha256')
    .update(action + '|' + entity + '|' + fingerprint).digest('hex');
async function auditBegin(r, action, entity, id, fingerprint) {
  const key = pendingKeyFor(action, entity, fingerprint);
  let entry = { at: new Date().toISOString(), action, entity, id: String(id) };
  const res = await r.set(key, entry, { nx: true }); // retry: mantém a intenção original
  if (res === null) { const ex = await r.get(key); if (validEntry(ex)) entry = ex; }
  return { key, entry };
}
async function auditFinish(r, pend) {
  await putAuditEntry(r, 'op:' + pend.key.slice('audit-pending:'.length), pend.entry);
  await r.del(pend.key);
}
// Repetição idempotente (same/already): repara a auditoria se houver
// intenção pendente desta operação; sem intenção, não audita nada.
async function auditRepair(r, action, entity, fingerprint) {
  const key = pendingKeyFor(action, entity, fingerprint);
  const ex = await r.get(key);
  if (!validEntry(ex)) return false;
  await auditFinish(r, { key, entry: ex });
  return true;
}
module.exports = { audit, auditEntries, auditState, auditCore, putAuditEntry,
  auditBegin, auditFinish, auditRepair };
