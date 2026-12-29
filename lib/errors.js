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
    .replace(/(token|password|secret|api[_-]?key|authorization)\s*[:=]\s*\S+/gi, '$1=[redigido]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redigido]')
    .slice(0, 300);
}
function logError({ id, route, status, code, cause, startedAt }) {
  console.error(JSON.stringify({
    level: 'error', correlationId: id, route: route || null, status, code,
    durationMs: startedAt ? Date.now() - startedAt : null,
    cause: cause ? redact(cause.message || cause) : null,
  }));
}
function sendError(req, res, status, code, message, cause, startedAt) {
  const id = correlationId(req);
  if (status >= 500) logError({ id, route: req && req.url, status, code, cause, startedAt });
  return res.status(status).json({ error: message, code, correlationId: id });
}
const internal = (req, res, cause, startedAt) =>
  sendError(req, res, 500, 'internal_error', 'Erro interno. Tente mais tarde.', cause, startedAt);
const upstream = (req, res, cause, startedAt) =>
  sendError(req, res, 502, 'upstream_unavailable', 'Serviço externo indisponível. Tente mais tarde.', cause, startedAt);
module.exports = { correlationId, redact, logError, sendError, internal, upstream };
