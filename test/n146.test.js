// N146 Solar A1 — testes sintéticos, sem segredos/dados reais.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const auth = require('../lib/auth');

const PW = 'palavra-passe-sintetica-de-teste';
const SECRET = 'segredo-de-sessao-sintetico-com-mais-de-32-caracteres';
const env = { DASH_PASSWORD: PW, DASH_SESSION_SECRET: SECRET, DASH_AUTH_MAX_FAILURES: '3', DASH_AUTH_LOCK_BASE_SECONDS: '60', DASH_AUTH_LOCK_MAX_SECONDS: '3600' };

function fakeStore() {
  const m = new Map();
  return {
    map: m,
    async get(k) { return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null; },
    async set(k, v) { m.set(k, JSON.parse(JSON.stringify(v))); },
    async del(k) { m.delete(k); },
  };
}
function fakeRes() {
  return {
    statusCode: 0, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; },
  };
}
const req = (over = {}) => ({ method: 'GET', url: '/api/data', headers: { 'x-real-ip': '203.0.113.7' }, ...over });
function makeAuth(store = fakeStore(), now = () => 1_700_000_000_000, e = env) {
  return { a: auth.createAuth({ getStore: async () => store, env: e, now }), store };
}

test('comparação em tempo constante: igual, diferente, comprimentos, inválidos', () => {
  assert.equal(auth.constantTimeEqual(PW, PW), true);
  assert.equal(auth.constantTimeEqual(PW, PW + 'x'), false);
  assert.equal(auth.constantTimeEqual('', PW), false);
  assert.equal(auth.constantTimeEqual(null, PW), false);
  assert.equal(auth.constantTimeEqual(PW, undefined), false);
});

test('login normal emite cookie HttpOnly Secure SameSite=Strict, sem palavra-passe', async () => {
  const { a } = makeAuth();
  const res = fakeRes();
  assert.equal(await a.login(req({ method: 'POST', url: '/api/login', body: { password: PW } }), res), true);
  assert.equal(res.statusCode, 200);
  const cookie = res.headers['Set-Cookie'];
  assert.match(cookie, /^dash_session=/);
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=Strict/);
  assert.ok(!cookie.includes(PW));
  // sessão válida autentica pedido seguinte
  const token = cookie.split(';')[0].split('=')[1];
  const res2 = fakeRes();
  assert.equal(await a.authOk(req({ headers: { 'x-real-ip': '203.0.113.7', cookie: 'dash_session=' + token } }), res2), true);
});

test('lembrar só alarga a sessão; expiração e rotação invalidam', async () => {
  const { a } = makeAuth();
  const res = fakeRes();
  await a.login(req({ method: 'POST', url: '/api/login', body: { password: PW, remember: true } }), res);
  assert.ok(res.body.sessionTtlSeconds > auth.DEFAULTS.sessionTtlSeconds);
  const { token } = auth.issueSession(SECRET, PW, 60, 1_700_000_000_000);
  assert.equal(auth.verifySession(token, SECRET, PW, 1_700_000_000_000 + 59_000), true);
  assert.equal(auth.verifySession(token, SECRET, PW, 1_700_000_000_000 + 61_000), false); // expirada
  assert.equal(auth.verifySession(token, SECRET, 'outra-palavra-sintetica', 1_700_000_000_000), false); // rotação da palavra-passe revoga
  assert.equal(auth.verifySession(token, 'outro-segredo-sintetico-com-mais-de-32-caracteres', PW, 1_700_000_000_000), false); // rotação do segredo revoga
  assert.equal(auth.verifySession(token + 'x', SECRET, PW, 1_700_000_000_000), false); // adulterada
  assert.equal(auth.verifySession('lixo', SECRET, PW), false);
});

test('força bruta simulada: fronteira exata bloqueia 429 progressivo, sem bloquear para sempre', async () => {
  let now = 1_700_000_000_000;
  const { a } = makeAuth(fakeStore(), () => now);
  const bad = () => req({ method: 'POST', url: '/api/login', body: { password: 'errada-sintetica' } });
  for (let i = 0; i < 2; i++) { const r = fakeRes(); assert.equal(await a.login(bad(), r), false); assert.equal(r.statusCode, 401); }
  const r3 = fakeRes(); assert.equal(await a.login(bad(), r3), false); assert.equal(r3.statusCode, 429); // 3.ª = limite
  assert.equal(r3.headers['Retry-After'], '60');
  // mesmo com a palavra-passe certa, durante o bloqueio é 429
  const r4 = fakeRes();
  assert.equal(await a.login(req({ method: 'POST', url: '/api/login', body: { password: PW } }), r4), false);
  assert.equal(r4.statusCode, 429);
  // outro IP não é afetado
  const r5 = fakeRes();
  assert.equal(await a.login(req({ method: 'POST', url: '/api/login', headers: { 'x-real-ip': '203.0.113.8' }, body: { password: PW } }), r5), true);
  // depois do bloqueio expira e o login normal volta; novo bloqueio duplica
  now += 61_000;
  for (let i = 0; i < 3; i++) { const r = fakeRes(); await a.login(bad(), r); if (i === 2) assert.equal(r.headers['Retry-After'], '120'); }
  now += 121_000;
  const r6 = fakeRes();
  assert.equal(await a.login(req({ method: 'POST', url: '/api/login', body: { password: PW } }), r6), true);
});

test('sucesso limpa contador; sem credencial não conta; fail-closed sem env/store', async () => {
  const { a, store } = makeAuth();
  const bad = () => req({ headers: { 'x-real-ip': '203.0.113.7', 'x-dash-password': 'errada' } });
  await a.authOk(bad(), fakeRes()); await a.authOk(bad(), fakeRes());
  const ok = fakeRes();
  assert.equal(await a.authOk(req({ headers: { 'x-real-ip': '203.0.113.7', 'x-dash-password': PW } }), ok), true);
  assert.equal(store.map.size, 0);
  for (let i = 0; i < 5; i++) { const r = fakeRes(); assert.equal(await a.authOk(req(), r), false); assert.equal(r.statusCode, 401); }
  const noEnv = makeAuth(fakeStore(), () => 1_700_000_000_000, {});
  const r = fakeRes(); assert.equal(await noEnv.a.authOk(req({ headers: { 'x-dash-password': PW } }), r), false); assert.equal(r.statusCode, 401);
  const broken = auth.createAuth({ getStore: async () => { throw new Error('down'); }, env });
  const r2 = fakeRes(); assert.equal(await broken.authOk(req({ headers: { 'x-dash-password': PW } }), r2), false); assert.equal(r2.statusCode, 503);
});

test('cookie em escrita exige header próprio (CSRF); GET não', async () => {
  const { a } = makeAuth();
  const { token } = auth.issueSession(SECRET, PW, 3600, 1_700_000_000_000);
  const cookie = 'dash_session=' + token;
  assert.equal(await a.authOk(req({ headers: { cookie } }), fakeRes()), true);
  const post = fakeRes();
  assert.equal(await a.authOk(req({ method: 'POST', headers: { cookie } }), post), false);
  assert.equal(post.statusCode, 401);
  assert.equal(await a.authOk(req({ method: 'POST', headers: { cookie, 'x-dash-request': '1' } }), fakeRes()), true);
});

test('browser: sem palavra-passe persistida, opt-in antigo apagado, SRI/CSP/worker íntegros', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!/localStorage\.setItem\('pw'|sessionStorage\.setItem\('pw'|localStorage\.getItem\('pw'\)/.test(html));
  assert.match(html, /localStorage\.removeItem\('pw'\)/);
  assert.ok(!html.includes('x-dash-password'));
  const scripts = [...html.matchAll(/<script src="(https:\/\/(?:cdnjs|cdn\.sheetjs)[^"]+)"([^>]*)><\/script>/g)];
  assert.equal(scripts.length, 2);
  for (const [, , attrs] of scripts) {
    assert.match(attrs, /integrity="sha512-[A-Za-z0-9+/=]+"/);
    assert.match(attrs, /crossorigin="anonymous"/);
  }
  assert.match(html, /pdf\.js\/6\.5\.438\/pdf\.min\.mjs',\s*'sha512-/);
  assert.match(html, /pdf\.js\/6\.5\.438\/pdf\.worker\.min\.mjs',\s*'sha512-/);
  assert.ok(!html.includes('0.18.5') && !html.includes('3.11.174'));
  assert.ok(!html.includes("workerSrc = 'https://"));
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
  // hash CSP do script inline confere com o conteúdo atual
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].pop()[1];
  const h = 'sha256-' + crypto.createHash('sha256').update(inline).digest('base64');
  assert.ok(csp.includes("'" + h + "'"), 'hash CSP inline desatualizado');
  const fatura = fs.readFileSync(path.join(__dirname, '..', 'fatura.js'), 'utf8');
  assert.match(fatura, /isEvalSupported: false/);
});
