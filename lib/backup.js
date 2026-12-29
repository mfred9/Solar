// N150: exportação completa JSON com schema/versão/checksum (sem encriptação:
// local/encriptação são decisões do Fred, §18 — o ficheiro fica com o utilizador).
const crypto = require('crypto');
const SCHEMA = 'solar-backup', VERSION = 1;
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object')
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
const checksum = data => crypto.createHash('sha256').update(canonical(data)).digest('hex');
function buildExport(data, at = new Date().toISOString()) {
  return { schema: SCHEMA, version: VERSION, exportedAt: at, checksum: checksum(data), data };
}
function verifyExport(p) {
  if (!p || typeof p !== 'object') return 'payload inválido';
  if (p.schema !== SCHEMA) return 'schema desconhecido';
  if (p.version !== VERSION) return `versão não suportada: ${p.version}`;
  const d = p.data;
  if (!d || !Array.isArray(d.faturas) || !Array.isArray(d.excedentes) || !Array.isArray(d.eredesDays))
    return 'dados incompletos (faturas/excedentes/eredesDays)';
  if (d.audit !== undefined && !Array.isArray(d.audit)) return 'auditoria inválida';
  if (p.checksum !== checksum(d)) return 'checksum não confere';
  return null;
}
module.exports = { SCHEMA, VERSION, canonical, checksum, buildExport, verifyExport };
