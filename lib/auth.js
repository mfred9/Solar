// Autenticação do painel (N146): sessão curta em cookie HttpOnly, comparação
// em tempo constante e rate-limit progressivo por IP+rota.
// A palavra-passe nunca é persistida no browser; «lembrar» só alarga a
// duração da sessão. Rodar DASH_PASSWORD invalida todas as sessões, porque
// a chave de assinatura deriva dela.
const crypto = require('crypto');

const COOKIE = 'dash_session';
// Parâmetros por omissão, configuráveis por ambiente. A decisão final dos
// valores é do operador (issue Solar#7, secção 18); estes são conservadores
// e nunca bloqueiam um IP indefinidamente (teto no bloqueio progressivo).
const DEFAULTS = {
  sessionTtlSeconds: 8 * 3600,        // sessão normal: 8 h
  rememberTtlSeconds: 30 * 24 * 3600, // «lembrar neste dispositivo»: 30 dias
  maxFailures: 10,                    // falhas por janela antes de bloquear
  windowSeconds: 15 * 60,             // janela de contagem de falhas
  lockBaseSeconds: 60,                // primeiro bloqueio; duplica a cada vez
  lockMaxSeconds: 3600,               // teto do bloqueio progressivo
};

function config(env = process.env) {
  const pos = (name, dflt) => {
    const n = Number(env[name]);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
  };
  return {
    sessionTtlSeconds: pos('DASH_SESSION_TTL_SECONDS', DEFAULTS.sessionTtlSeconds),
    rememberTtlSeconds: pos('DASH_REMEMBER_TTL_SECONDS', DEFAULTS.rememberTtlSeconds),
    maxFailures: pos('DASH_AUTH_MAX_FAILURES', DEFAULTS.maxFailures),
    windowSeconds: pos('DASH_AUTH_WINDOW_SECONDS', DEFAULTS.windowSeconds),
    lockBaseSeconds: pos('DASH_AUTH_LOCK_BASE_SECONDS', DEFAULTS.lockBaseSeconds),
    lockMaxSeconds: pos('DASH_AUTH_LOCK_MAX_SECONDS', DEFAULTS.lockMaxSeconds),
  };
}

// Comparação em tempo constante, sem fuga de comprimento: compara hashes.
function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function signingKey(password) {
  return crypto.createHash('sha256').update('dash-session-v1\0' + password).digest();
}

function issueSession(password, ttlSeconds, now = Date.now()) {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ exp, nonce: crypto.randomBytes(12).toString('base64url') })).toString('base64url');
  const sig = crypto.createHmac('sha256', signingKey(password)).update(payload).digest('base64url');
  return { token: payload + '.' + sig, exp };
}

function verifySession(token, password, now = Date.now()) {
  if (typeof token !== 'string' || !password) return false;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot), sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', signingKey(password)).update(payload).digest('base64url');
  if (!constantTimeEqual(sig, expected)) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Number.isFinite(exp) && exp > Math.floor(now / 1000);
  } catch { return false; }
}

function sessionCookie(token, ttlSeconds) {
  return `${COOKIE}=${token}; Path=/; Max-Age=${ttlSeconds}; HttpOnly; Secure; SameSite=Strict`;
}
function clearCookie() {
  return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}
function cookieValue(req, name = COOKIE) {
  const raw = req && req.headers && req.headers.cookie;
  if (typeof raw !== 'string') return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

function clientIp(req) {
  const h = (req && req.headers) || {};
  const real = typeof h['x-real-ip'] === 'string' && h['x-real-ip'].trim();
  if (real) return real;
  const fwd = typeof h['x-forwarded-for'] === 'string' && h['x-forwarded-for'].split(',')[0].trim();
  if (fwd) return fwd;
  return (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

function routeOf(req) {
  const url = String((req && req.url) || '/').split('?')[0];
  return url.replace(/[^A-Za-z0-9/_-]/g, '').slice(0, 80) || '/';
}

// Rate-limit progressivo com estado no Redis (partilhado entre instâncias).
// Chave por IP+rota; só falhas contam; sucesso limpa o contador.
// store: cliente com get/set/del/incr/expire (Upstash Redis ou falso em teste).
function createRateLimiter(store, cfg) {
  const key = (req) => `auth:fail:${clientIp(req)}:${routeOf(req)}`;
  async function check(req, now = Date.now()) {
    const st = await store.get(key(req));
    if (st && st.lockUntil && st.lockUntil > now) {
      return { locked: true, retryAfterSeconds: Math.ceil((st.lockUntil - now) / 1000) };
    }
    return { locked: false, retryAfterSeconds: 0 };
  }
  async function recordFailure(req, now = Date.now()) {
    const k = key(req);
    const st = (await store.get(k)) || { failures: 0, locks: 0, lockUntil: 0, windowStart: now };
    if (now - (st.windowStart || 0) > cfg.windowSeconds * 1000 && !(st.lockUntil > now)) {
      st.failures = 0; st.windowStart = now; // janela nova; locks mantém a progressão
    }
    st.failures = (st.failures || 0) + 1;
    let locked = false, retryAfterSeconds = 0;
    if (st.failures >= cfg.maxFailures) {
      st.locks = (st.locks || 0) + 1;
      const lockSeconds = Math.min(cfg.lockBaseSeconds * 2 ** (st.locks - 1), cfg.lockMaxSeconds);
      st.lockUntil = now + lockSeconds * 1000;
      st.failures = 0; st.windowStart = now;
      locked = true; retryAfterSeconds = lockSeconds;
    }
    const ttl = Math.max(cfg.windowSeconds, Math.ceil(((st.lockUntil || now) - now) / 1000)) + 60;
    await store.set(k, st, { ex: ttl });
    return { locked, retryAfterSeconds };
  }
  async function recordSuccess(req) { await store.del(key(req)); }
  return { check, recordFailure, recordSuccess };
}

// authOk(req,res): true se autenticado; caso contrário já respondeu.
// Aceita cookie de sessão (browser) ou header x-dash-password (clientes API),
// ambos sujeitos a rate-limit nas falhas. Fail-closed: sem DASH_PASSWORD ou
// sem store de rate-limit, nega.
function createAuth({ getStore, env = process.env, now = () => Date.now() }) {
  const cfg = config(env);
  async function limiter() { return createRateLimiter(await getStore(), cfg); }

  async function deny(req, res, status, error, retryAfterSeconds) {
    if (retryAfterSeconds) res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(status).json({ error });
    return false;
  }

  async function authOk(req, res) {
    const password = env.DASH_PASSWORD;
    if (!password) return deny(req, res, 401, 'Palavra-passe inválida.');
    let rl;
    try { rl = await limiter(); } catch { return deny(req, res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
    let gate;
    try { gate = await rl.check(req, now()); } catch { return deny(req, res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
    if (gate.locked) return deny(req, res, 429, 'Demasiadas tentativas. Tente mais tarde.', gate.retryAfterSeconds);

    const viaCookie = verifySession(cookieValue(req), password, now());
    // Cookie é ambiente: em pedidos que escrevem exige header próprio,
    // que um formulário cross-site não consegue definir (defesa CSRF,
    // além de SameSite=Strict).
    const method = String((req && req.method) || 'GET').toUpperCase();
    const csrfOk = method === 'GET' || method === 'HEAD' ||
      (req.headers && req.headers['x-dash-request'] === '1');
    if (viaCookie && csrfOk) return true;

    const header = req.headers && req.headers['x-dash-password'];
    if (typeof header === 'string' && header) {
      if (constantTimeEqual(header, password)) {
        try { await rl.recordSuccess(req); } catch { /* sucesso já provado */ }
        return true;
      }
      let r = { locked: false, retryAfterSeconds: 0 };
      try { r = await rl.recordFailure(req, now()); } catch { return deny(req, res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
      if (r.locked) return deny(req, res, 429, 'Demasiadas tentativas. Tente mais tarde.', r.retryAfterSeconds);
      return deny(req, res, 401, 'Palavra-passe inválida.');
    }
    // Sem credencial apresentada não conta como tentativa de força bruta.
    return deny(req, res, 401, 'Palavra-passe inválida.');
  }

  // Login: troca a palavra-passe (uma vez, no corpo) por cookie de sessão.
  async function login(req, res) {
    const password = env.DASH_PASSWORD;
    if (!password) return deny(req, res, 401, 'Palavra-passe inválida.');
    let rl;
    try { rl = await limiter(); } catch { return deny(req, res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
    let gate;
    try { gate = await rl.check(req, now()); } catch { return deny(req, res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
    if (gate.locked) return deny(req, res, 429, 'Demasiadas tentativas. Tente mais tarde.', gate.retryAfterSeconds);
    const given = req.body && req.body.password;
    if (!constantTimeEqual(typeof given === 'string' ? given : '', password)) {
      let r = { locked: false, retryAfterSeconds: 0 };
      try { r = await rl.recordFailure(req, now()); } catch { return deny(req, res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
      if (r.locked) return deny(req, res, 429, 'Demasiadas tentativas. Tente mais tarde.', r.retryAfterSeconds);
      return deny(req, res, 401, 'Palavra-passe inválida.');
    }
    try { await rl.recordSuccess(req); } catch { /* idem */ }
    const ttl = req.body && req.body.remember ? cfg.rememberTtlSeconds : cfg.sessionTtlSeconds;
    const { token } = issueSession(password, ttl, now());
    res.setHeader('Set-Cookie', sessionCookie(token, ttl));
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, sessionTtlSeconds: ttl });
    return true;
  }

  function logout(req, res) {
    res.setHeader('Set-Cookie', clearCookie());
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true });
    return true;
  }

  return { authOk, login, logout, config: cfg };
}

module.exports = {
  COOKIE, DEFAULTS, config, constantTimeEqual, issueSession, verifySession,
  sessionCookie, clearCookie, cookieValue, clientIp, routeOf,
  createRateLimiter, createAuth,
};
