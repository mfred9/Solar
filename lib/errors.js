// N155: erros seguros + observabilidade. Cliente recebe código estável,
// mensagem segura e correlation id; log estruturado sem segredos.
const crypto = require('crypto');

function correlationId(req) {
  const h = req && req.headers && (req.headers['x-correlation-id'] || req.headers['x-request-id']);
  return typeof h === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(h) ? h : crypto.randomUUID();
}
function redact(text) {
  let s = String(text == null ? '' : text);
  for (const [k, v] of Object.entries(process.env)) {
    if (v && v.length >= 6 && /KEY|TOKEN|SECRET|PASSWORD|SN/i.test(k)) s = s.split(v).join('[redigido]');
  }
  return s
    .replace(/https?:\/\/[^\s/@:]+:[^\s/@]+@/gi, 'https://[redigido]@')
    .replace(/(token|password|secret|api[_-]?key|authorization|cookie|session)\s*[:=]\s*\S+/gi, '$1=[redigido]')
    .replace(/(Bearer|Basic)\s+\S+/gi, '$1 [redigido]')
    .slice(0, 300);
}
function routeOf(url) {
  try { return new URL(url || '/', 'http://local').pathname; } catch { return null; }
}
function causeCategory(cause) {
  if (!cause) return null;
  if (typeof cause === 'string') return 'upstream';
  return redact(cause.code || cause.name || 'Error').slice(0, 60);
}
function logError({ id, route, status, code, cause, startedAt }) {
  console.error(JSON.stringify({
    level: 'error', correlationId: id, route: routeOf(route), status, code,
    durationMs: Math.max(0, Date.now() - (startedAt || Date.now())),
    causeCategory: causeCategory(cause),
  }));
}
function sendError(req, res, status, code, message, cause, startedAt, extra) {
  const id = correlationId(req);
  if (status >= 500) logError({ id, route: req && req.url, status, code, cause, startedAt: startedAt || (req && req._startedAt) });
  return res.status(status).json({ error: message, code, correlationId: id, ...(extra || {}) });
}
function safeValue(v) {
  const t = String(v ?? '');
  return /^\d{1,4}(-\d{1,2}){0,2}$/.test(t) ? t : '[inválido]';
}
function wrap(handler) {
  return async (req, res) => {
    req._startedAt = Date.now();
    try { return await handler(req, res); }
    catch (e) { return internal(req, res, e); }
  };
}
const internal = (req, res, cause, startedAt) =>
  sendError(req, res, 500, 'internal_error', 'Erro interno. Tente mais tarde.', cause, startedAt);
const upstream = (req, res, cause, startedAt) =>
  sendError(req, res, 502, 'upstream_unavailable', 'Serviço externo indisponível. Tente mais tarde.', cause, startedAt);
module.exports = { correlationId, redact, logError, sendError, internal, upstream, wrap, routeOf, safeValue };
