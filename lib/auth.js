// Autenticação do painel (N146 + correções N158–N161): sessão em cookie
// HttpOnly assinada com segredo independente da palavra-passe, comparação
// em tempo constante, rate-limit progressivo por IP com reserva atómica
// da tentativa e revogação real no logout.
// A palavra-passe nunca é persistida no browser; «lembrar» só alarga a
// duração da sessão. Rodar DASH_PASSWORD ou DASH_SESSION_SECRET invalida
// todas as sessões. Um token roubado não permite testar palpites da
// palavra-passe offline: a assinatura e a versão da palavra-passe usam
// o segredo de sessão (alta entropia), nunca a palavra-passe sozinha.
const crypto = require('crypto');
const { applyApiHeaders } = require('./headers');
const { correlationId } = require('./errors');

const COOKIE = 'dash_session';
// Parâmetros por omissão, configuráveis por ambiente. A decisão final dos
// valores é do operador (issue Solar#7, secção 18); estes são conservadores
// e nunca bloqueiam um IP indefinidamente (teto no bloqueio progressivo).
const DEFAULTS = {
  sessionTtlSeconds: 8 * 3600,        // sessão normal: 8 h
  rememberTtlSeconds: 30 * 24 * 3600, // «lembrar neste dispositivo»: 30 dias
  maxFailures: 10,                    // tentativas por janela antes de bloquear
  windowSeconds: 15 * 60,             // janela de contagem
  lockBaseSeconds: 60,                // primeiro bloqueio; duplica a cada vez
  lockMaxSeconds: 3600,               // teto do bloqueio progressivo
};
const MIN_SECRET_LENGTH = 32;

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

function validSecret(secret) {
  return typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH;
}

// Comparação em tempo constante, sem fuga de comprimento: compara hashes.
function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function signingKey(secret) {
  return crypto.createHash('sha256').update('dash-session-v2\0' + secret).digest();
}
// Versão da palavra-passe dentro do token: HMAC com o segredo de sessão.
// Rodar a palavra-passe muda a versão e invalida sessões; sem o segredo,
// o valor não serve para testar palpites offline.
function passwordVersion(secret, password) {
  return crypto.createHmac('sha256', signingKey(secret))
    .update('pw-version\0' + password).digest('base64url').slice(0, 22);
}

function issueSession(secret, password, ttlSeconds, now = Date.now()) {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({
    exp,
    jti: crypto.randomBytes(16).toString('base64url'),
    pwv: passwordVersion(secret, password),
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', signingKey(secret)).update(payload).digest('base64url');
  return { token: payload + '.' + sig, exp };
}

// Devolve o payload se assinatura, expiração e versão da palavra-passe
// conferirem; caso contrário null.
function parseSession(token, secret, password, now = Date.now()) {
  if (typeof token !== 'string' || !validSecret(secret) || !password) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot), sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', signingKey(secret)).update(payload).digest('base64url');
  if (!constantTimeEqual(sig, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!Number.isFinite(p.exp) || p.exp <= Math.floor(now / 1000)) return null;
    if (typeof p.jti !== 'string' || !p.jti) return null;
    if (!constantTimeEqual(String(p.pwv || ''), passwordVersion(secret, password))) return null;
    return p;
  } catch { return null; }
}
function verifySession(token, secret, password, now = Date.now()) {
  return parseSession(token, secret, password, now) !== null;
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

function validIp(s) {
  if (typeof s !== 'string') return null;
  let v = s.trim().toLowerCase();
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1);
  if (v.startsWith('::ffff:') && /^\d+\.\d+\.\d+\.\d+$/.test(v.slice(7))) v = v.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v) && v.split('.').every(o => Number(o) <= 255)) return v;
  if (/^[0-9a-f:]+$/.test(v) && v.includes(':') && v.length <= 45) return v;
  return null;
}
// IP do cliente sem confiar em valores forjáveis pelo cliente: na Vercel,
// a plataforma acrescenta o IP real ao fim de x-forwarded-for (e define
// x-vercel-forwarded-for); valores que o cliente injete ficam no início
// da lista. Por isso usa-se a ÚLTIMA entrada válida da cadeia, nunca a
// primeira nem um x-real-ip solto quando há cadeia da plataforma.
function clientIp(req) {
  const h = (req && req.headers) || {};
  for (const name of ['x-vercel-forwarded-for', 'x-forwarded-for']) {
    if (typeof h[name] === 'string') {
      const parts = h[name].split(',');
      for (let i = parts.length - 1; i >= 0; i--) {
        const ip = validIp(parts[i]);
        if (ip) return ip;
      }
    }
  }
  const real = validIp(h['x-real-ip']);
  if (real) return real;
  return validIp(req && req.socket && req.socket.remoteAddress) || 'unknown';
}

function routeOf(req) {
  const url = String((req && req.url) || '/').split('?')[0];
  return url.replace(/[^A-Za-z0-9/_-]/g, '').slice(0, 80) || '/';
}

// Rate-limit progressivo por IP (não por rota: alternar rotas não dilui o
// limite), com reserva atómica da tentativa ANTES de verificar a
// palavra-passe: em concorrência, só maxFailures tentativas por janela
// chegam à verificação; as restantes recebem 429 sem verificar palpite.
// No Redis a transição de estado é um script Lua atómico; sem eval
// (store falso em teste / instância única) serializa-se por chave.
// Só tentativas com credencial contam; sucesso limpa contador e progressão.
const RESERVE_LUA = `
local now = tonumber(ARGV[1]); local maxf = tonumber(ARGV[2])
local win = tonumber(ARGV[3]) * 1000; local base = tonumber(ARGV[4]); local maxl = tonumber(ARGV[5])
local raw = redis.call('GET', KEYS[1]); local st
if raw then st = cjson.decode(raw) else st = {attempts=0, locks=0, lockUntil=0, windowStart=now} end
if st.lockUntil and st.lockUntil > now then return {0, math.ceil((st.lockUntil - now) / 1000)} end
if now - (st.windowStart or 0) > win then st.attempts = 0; st.windowStart = now end
st.attempts = (st.attempts or 0) + 1
if st.attempts > maxf then
  st.locks = (st.locks or 0) + 1
  local lock = math.min(base * (2 ^ (st.locks - 1)), maxl)
  st.lockUntil = now + lock * 1000; st.attempts = 0; st.windowStart = now
  redis.call('SET', KEYS[1], cjson.encode(st), 'EX', math.max(math.ceil(win / 1000), lock) + 60)
  return {0, lock}
end
redis.call('SET', KEYS[1], cjson.encode(st), 'EX', math.ceil(win / 1000) + 60)
return {1, 0}`;
const FAILURE_LUA = `
local now = tonumber(ARGV[1]); local maxf = tonumber(ARGV[2])
local win = tonumber(ARGV[3]) * 1000; local base = tonumber(ARGV[4]); local maxl = tonumber(ARGV[5])
local raw = redis.call('GET', KEYS[1]); local st
if raw then st = cjson.decode(raw) else st = {attempts=0, locks=0, lockUntil=0, windowStart=now} end
if st.lockUntil and st.lockUntil > now then return {0, math.ceil((st.lockUntil - now) / 1000)} end
if (st.attempts or 0) >= maxf then
  st.locks = (st.locks or 0) + 1
  local lock = math.min(base * (2 ^ (st.locks - 1)), maxl)
  st.lockUntil = now + lock * 1000; st.attempts = 0; st.windowStart = now
  redis.call('SET', KEYS[1], cjson.encode(st), 'EX', math.max(math.ceil(win / 1000), lock) + 60)
  return {1, lock}
end
return {0, 0}`;

const mutexes = new Map();
function withMutex(key, fn) {
  const prev = mutexes.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  mutexes.set(key, run.catch(() => {}));
  return run;
}

function createRateLimiter(store, cfg) {
  // Uma só chave por IP: login e header em qualquer rota partilham o limite.
  const key = (req) => `auth:fail:${clientIp(req)}`;
  const args = (now) => [now, cfg.maxFailures, cfg.windowSeconds, cfg.lockBaseSeconds, cfg.lockMaxSeconds];

  // Transição de estado equivalente aos scripts Lua, para stores sem eval.
  async function transition(k, now, kind) {
    const st = (await store.get(k)) || { attempts: 0, locks: 0, lockUntil: 0, windowStart: now };
    if (st.lockUntil && st.lockUntil > now) {
      return kind === 'reserve'
        ? { allowed: false, locked: true, retryAfterSeconds: Math.ceil((st.lockUntil - now) / 1000) }
        : { locked: false, retryAfterSeconds: Math.ceil((st.lockUntil - now) / 1000) };
    }
    const lockNow = async () => {
      st.locks = (st.locks || 0) + 1;
      const lock = Math.min(cfg.lockBaseSeconds * 2 ** (st.locks - 1), cfg.lockMaxSeconds);
      st.lockUntil = now + lock * 1000; st.attempts = 0; st.windowStart = now;
      await store.set(k, st, { ex: Math.max(cfg.windowSeconds, lock) + 60 });
      return lock;
    };
    if (kind === 'reserve') {
      if (now - (st.windowStart || 0) > cfg.windowSeconds * 1000) { st.attempts = 0; st.windowStart = now; }
      st.attempts = (st.attempts || 0) + 1;
      if (st.attempts > cfg.maxFailures) {
        const lock = await lockNow();
        return { allowed: false, locked: true, retryAfterSeconds: lock };
      }
      await store.set(k, st, { ex: cfg.windowSeconds + 60 });
      return { allowed: true, locked: false, retryAfterSeconds: 0 };
    }
    if ((st.attempts || 0) >= cfg.maxFailures) {
      const lock = await lockNow();
      return { locked: true, retryAfterSeconds: lock };
    }
    return { locked: false, retryAfterSeconds: 0 };
  }

  async function run(req, now, kind) {
    const k = key(req);
    if (store && typeof store.eval === 'function') {
      const r = await store.eval(kind === 'reserve' ? RESERVE_LUA : FAILURE_LUA, [k], args(now));
      const [a, retry] = Array.isArray(r) ? r : [0, 0];
      return kind === 'reserve'
        ? { allowed: Number(a) === 1, locked: Number(a) !== 1, retryAfterSeconds: Number(retry) || 0 }
        : { locked: Number(a) === 1, retryAfterSeconds: Number(retry) || 0 };
    }
    return withMutex(k, () => transition(k, now, kind));
  }

  return {
    // Reserva uma tentativa; allowed=false => 429 sem verificar palpite.
    reserve: (req, now = Date.now()) => run(req, now, 'reserve'),
    // Regista a falha de uma tentativa reservada; pode disparar o bloqueio.
    recordFailure: (req, now = Date.now()) => run(req, now, 'failure'),
    async recordSuccess(req) { await store.del(key(req)); },
    async check(req, now = Date.now()) {
      const st = await store.get(key(req));
      if (st && st.lockUntil && st.lockUntil > now) {
        return { locked: true, retryAfterSeconds: Math.ceil((st.lockUntil - now) / 1000) };
      }
      return { locked: false, retryAfterSeconds: 0 };
    },
  };
}

const revokedKey = (jti) => `auth:revoked:${jti}`;

// authOk(req,res): true se autenticado; caso contrário já respondeu.
// Aceita cookie de sessão (browser, com revogação verificada no store)
// ou header x-dash-password (clientes API); tentativas com credencial
// passam pela reserva atómica do rate-limit. Fail-closed: sem
// DASH_PASSWORD, sem DASH_SESSION_SECRET válido ou sem store, nega.
function createAuth({ getStore, env = process.env, now = () => Date.now() }) {
  const cfg = config(env);

  async function deny(res, status, error, retryAfterSeconds) {
    applyApiHeaders(res);
    if (retryAfterSeconds) res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(status).json({ error, code: status === 429 ? 'rate_limited' : 'unauthorized', correlationId: correlationId(null) });
    return false;
  }
  // null se pode prosseguir; senão já respondeu (fail-closed).
  async function gate(res) {
    if (!env.DASH_PASSWORD) { await deny(res, 401, 'Palavra-passe inválida.'); return null; }
    if (!validSecret(env.DASH_SESSION_SECRET)) {
      await deny(res, 503, 'Autenticação não configurada: defina DASH_SESSION_SECRET (ver INSTALAR.md).');
      return null;
    }
    try { return await getStore(); }
    catch { await deny(res, 503, 'Autenticação indisponível. Tente mais tarde.'); return null; }
  }
  // Verifica um palpite com reserva atómica prévia.
  async function attempt(req, res, store, given) {
    const rl = createRateLimiter(store, cfg);
    let slot;
    try { slot = await rl.reserve(req, now()); }
    catch { return deny(res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
    if (!slot.allowed) return deny(res, 429, 'Demasiadas tentativas. Tente mais tarde.', slot.retryAfterSeconds);
    if (constantTimeEqual(given, env.DASH_PASSWORD)) {
      try { await rl.recordSuccess(req); } catch { /* sucesso já provado */ }
      return true;
    }
    let r;
    try { r = await rl.recordFailure(req, now()); }
    catch { return deny(res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
    if (r.locked) return deny(res, 429, 'Demasiadas tentativas. Tente mais tarde.', r.retryAfterSeconds);
    return deny(res, 401, 'Palavra-passe inválida.');
  }

  async function authOk(req, res) {
    const store = await gate(res);
    if (!store) return false;
    const session = parseSession(cookieValue(req), env.DASH_SESSION_SECRET, env.DASH_PASSWORD, now());
    if (session) {
      let revoked;
      try { revoked = await store.get(revokedKey(session.jti)); }
      catch { return deny(res, 503, 'Autenticação indisponível. Tente mais tarde.'); }
      if (!revoked) {
        // Cookie é ambiente: em pedidos que escrevem exige header próprio,
        // que um formulário cross-site não consegue definir (defesa CSRF,
        // além de SameSite=Strict).
        const method = String((req && req.method) || 'GET').toUpperCase();
        const csrfOk = method === 'GET' || method === 'HEAD' ||
          (req.headers && req.headers['x-dash-request'] === '1');
        if (csrfOk) return true;
        return deny(res, 401, 'Palavra-passe inválida.');
      }
      // Token revogado (logout): não autentica, mesmo copiado.
      return deny(res, 401, 'Sessão terminada. Inicie sessão outra vez.');
    }
    const header = req.headers && req.headers['x-dash-password'];
    if (typeof header === 'string' && header) return attempt(req, res, store, header);
    // Sem credencial apresentada não conta como tentativa de força bruta.
    return deny(res, 401, 'Palavra-passe inválida.');
  }

  // Login: troca a palavra-passe (uma vez, no corpo) por cookie de sessão.
  async function login(req, res) {
    const store = await gate(res);
    if (!store) return false;
    const given = req.body && req.body.password;
    // Guardar vazio não é uma tentativa: não conta para o rate-limit.
    if (typeof given !== 'string' || !given) return deny(res, 401, 'Palavra-passe inválida.');
    const ok = await attempt(req, res, store, given);
    if (!ok) return false;
    const ttl = req.body && req.body.remember ? cfg.rememberTtlSeconds : cfg.sessionTtlSeconds;
    const { token } = issueSession(env.DASH_SESSION_SECRET, env.DASH_PASSWORD, ttl, now());
    applyApiHeaders(res);
    res.setHeader('Set-Cookie', sessionCookie(token, ttl));
    res.status(200).json({ ok: true, sessionTtlSeconds: ttl });
    return true;
  }

  // Logout revoga a sessão no servidor: uma cópia do token deixa de valer.
  async function logout(req, res) {
    applyApiHeaders(res);
    res.setHeader('Set-Cookie', clearCookie());
    const session = parseSession(cookieValue(req), env.DASH_SESSION_SECRET, env.DASH_PASSWORD, now());
    if (session) {
      try {
        const store = await getStore();
        const ttl = Math.max(60, session.exp - Math.floor(now() / 1000));
        await store.set(revokedKey(session.jti), 1, { ex: ttl });
      } catch {
        res.status(503).json({ error: 'Não consegui revogar a sessão no servidor. Tente outra vez.', code: 'internal_error', correlationId: correlationId(req) });
        return false;
      }
    }
    res.status(200).json({ ok: true });
    return true;
  }

  return { authOk, login, logout, config: cfg };
}

module.exports = {
  COOKIE, DEFAULTS, MIN_SECRET_LENGTH, config, validSecret, constantTimeEqual,
  issueSession, parseSession, verifySession,
  sessionCookie, clearCookie, cookieValue, clientIp, routeOf,
  createRateLimiter, createAuth,
};
