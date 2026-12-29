// N147: headers de segurança para respostas API/auth/erro.
// A página mantém a CSP em <meta> (index.html); frame-ancestors e os
// restantes headers HTTP da página exigem configuração de deploy
// (vercel.json), ausente do snapshot N147 — decisão/etapa explícita,
// não fingida aqui. Sem report-uri/report-to: decisão do Fred pendente.
const API_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "form-action 'none'",
].join('; ');

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': API_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

// Aplica headers a uma resposta API sensível (auth, dados, erros).
// no-store sempre: respostas autenticadas/erro nunca em cache partilhada.
function applyApiHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  res.setHeader('Cache-Control', 'no-store');
  return res;
}

module.exports = { API_CSP, SECURITY_HEADERS, applyApiHeaders };
