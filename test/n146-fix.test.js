// N158–N161 — correções da primeira revisão do N146. Sintético, sem segredos reais.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const auth = require('../lib/auth');

const PW = 'palavra-passe-sintetica-de-teste';
const SECRET = 'segredo-de-sessao-sintetico-com-mais-de-32-caracteres';
const env = { DASH_PASSWORD: PW, DASH_SESSION_SECRET: SECRET, DASH_AUTH_MAX_FAILURES: '3', DASH_AUTH_LOCK_BASE_SECONDS: '60', DASH_AUTH_LOCK_MAX_SECONDS: '3600' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Store falso com latência, para expor corridas read-modify-write.
function fakeStore(delay = 5) {
  const m = new Map();
  return {
    map: m,
    async get(k) { await sleep(delay); return m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null; },
    async set(k, v) { await sleep(delay); m.set(k, JSON.parse(JSON.stringify(v))); },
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
const makeAuth = (store = fakeStore(), now = () => 1_700_000_000_000, e = env) =>
  auth.createAuth({ getStore: async () => store, env: e, now });
const badLogin = (headers = { 'x-real-ip': '203.0.113.7' }, url = '/api/login') =>
  ({ method: 'POST', url, headers, body: { password: 'errada-sintetica' } });

test('N146-1 concorrência: reserva atómica limita palpites verificados ao máximo', async () => {
  const a = makeAuth();
  const codes = await Promise.all(Array.from({ length: 20 }, async () => {
    const r = fakeRes(); await a.login(badLogin(), r); return r.statusCode;
  }));
  assert.equal(codes.filter(c => c === 401).length, 3); // só 3 palpites verificados
  assert.equal(codes.filter(c => c === 429).length, 17);
});

test('N146-1 IP forjado não muda a chave; última entrada da cadeia manda', async () => {
  assert.equal(auth.clientIp({ headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.7', 'x-real-ip': '198.51.100.2' } }), '203.0.113.7');
  assert.equal(auth.clientIp({ headers: { 'x-vercel-forwarded-for': '198.51.100.1, 203.0.113.9', 'x-forwarded-for': '198.51.100.3' } }), '203.0.113.9');
  assert.equal(auth.clientIp({ headers: { 'x-forwarded-for': 'lixo, também-lixo', 'x-real-ip': '203.0.113.7' } }), '203.0.113.7');
  assert.equal(auth.clientIp({ headers: {}, socket: { remoteAddress: '::ffff:203.0.113.7' } }), '203.0.113.7');
  const a = makeAuth();
  const codes = [];
  for (let i = 0; i < 4; i++) {
    const r = fakeRes();
    await a.login(badLogin({ 'x-real-ip': '198.51.100.' + i, 'x-forwarded-for': `198.51.100.${i}, 203.0.113.7` }), r);
    codes.push(r.statusCode);
  }
  assert.deepEqual(codes, [401, 401, 429, 429]);
});

test('N146-1 alternar rotas não dilui o limite', async () => {
  const a = makeAuth();
  const codes = [];
  const attempts = [
    () => a.login(badLogin(), fakeRes()),
    async () => { const r = fakeRes(); await a.authOk({ method: 'GET', url: '/api/data', headers: { 'x-real-ip': '203.0.113.7', 'x-dash-password': 'errada' } }, r); return r; },
    async () => { const r = fakeRes(); await a.authOk({ method: 'GET', url: '/api/status', headers: { 'x-real-ip': '203.0.113.7', 'x-dash-password': 'errada' } }, r); return r; },
  ];
  // login devolve boolean; normalizar pelos status das respostas
  const r1 = fakeRes(); await a.login(badLogin(), r1); codes.push(r1.statusCode);
  codes.push((await attempts[1]()).statusCode);
  codes.push((await attempts[2]()).statusCode);
  assert.deepEqual(codes, [401, 401, 429]);
  // e o login também fica bloqueado pelo mesmo contador
  const r = fakeRes();
  assert.equal(await a.login({ method: 'POST', url: '/api/login', headers: { 'x-real-ip': '203.0.113.7' }, body: { password: PW } }, r), false);
  assert.equal(r.statusCode, 429);
});

test('N146-2 bibliotecas atualizadas com SRI; versões vulneráveis ausentes', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!html.includes('xlsx/0.18.5') && !html.includes('pdf.js/3.11.174'));
  assert.match(html, /cdn\.sheetjs\.com\/xlsx-0\.20\.3\/package\/dist\/xlsx\.full\.min\.js" integrity="sha512-[A-Za-z0-9+/=]+"/);
  assert.match(html, /pdf\.js\/6\.5\.438\/pdf\.min\.mjs',\s*'sha512-[A-Za-z0-9+/=]+'/);
  assert.match(html, /pdf\.js\/6\.5\.438\/pdf\.worker\.min\.mjs',\s*'sha512-[A-Za-z0-9+/=]+'/);
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /script-src[^;]*https:\/\/cdn\.sheetjs\.com/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
  const fatura = fs.readFileSync(path.join(__dirname, '..', 'fatura.js'), 'utf8');
  assert.match(fatura, /isEvalSupported: false/);
});

test('N146-3 token roubado não confirma palpites offline; segredo obrigatório', async () => {
  const { token } = auth.issueSession(SECRET, PW, 3600, 1_700_000_000_000);
  const [payload, sig] = token.split('.');
  // Ataque antigo: chave derivada só da palavra-passe — nem o palpite certo confirma.
  const offline = g => crypto.createHmac('sha256',
    crypto.createHash('sha256').update('dash-session-v1\0' + g).digest())
    .update(payload).digest('base64url') === sig;
  assert.equal(offline(PW), false);
  const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  assert.ok(p.jti && p.pwv && !JSON.stringify(p).includes(PW));
  // Sem segredo (ou curto): fail-closed 503, mesmo com palavra-passe certa.
  for (const e of [{ DASH_PASSWORD: PW }, { DASH_PASSWORD: PW, DASH_SESSION_SECRET: 'curto' }]) {
    const a = makeAuth(fakeStore(0), () => 1_700_000_000_000, e);
    const r = fakeRes();
    assert.equal(await a.login({ method: 'POST', url: '/api/login', headers: { 'x-real-ip': '203.0.113.7' }, body: { password: PW } }, r), false);
    assert.equal(r.statusCode, 503);
  }
});

test('N146-3 logout revoga token copiado; outra sessão continua válida', async () => {
  const store = fakeStore(0);
  const a = makeAuth(store);
  const login = async () => {
    const r = fakeRes();
    assert.equal(await a.login({ method: 'POST', url: '/api/login', headers: { 'x-real-ip': '203.0.113.7' }, body: { password: PW } }, r), true);
    return r.headers['Set-Cookie'].split(';')[0].split('=')[1];
  };
  const tok1 = await login(), tok2 = await login();
  assert.notEqual(tok1, tok2);
  const out = fakeRes();
  assert.equal(await a.logout({ method: 'POST', url: '/api/logout', headers: { cookie: 'dash_session=' + tok1 } }, out), true);
  assert.match(out.headers['Set-Cookie'], /Max-Age=0/);
  const copied = fakeRes();
  assert.equal(await a.authOk({ method: 'GET', url: '/api/data', headers: { 'x-real-ip': '203.0.113.7', cookie: 'dash_session=' + tok1 } }, copied), false);
  assert.equal(copied.statusCode, 401);
  assert.equal(await a.authOk({ method: 'GET', url: '/api/data', headers: { 'x-real-ip': '203.0.113.7', cookie: 'dash_session=' + tok2 } }, fakeRes()), true);
});

test('N146-4 guardar vazio não conta nem bloqueia; logout acessível na UI', async () => {
  const a = makeAuth(fakeStore(0));
  for (let i = 0; i < 5; i++) {
    const r = fakeRes();
    assert.equal(await a.login({ method: 'POST', url: '/api/login', headers: { 'x-real-ip': '203.0.113.7' }, body: { password: '' } }, r), false);
    assert.equal(r.statusCode, 401);
  }
  const ok = fakeRes();
  assert.equal(await a.login({ method: 'POST', url: '/api/login', headers: { 'x-real-ip': '203.0.113.7' }, body: { password: PW } }, ok), true);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /id="btnLogout"[^>]*>Terminar sessão</);
  assert.match(html, /\$\('btnLogout'\)\.addEventListener\('click'/);
  assert.match(html, /fetch\('\/api\/logout', \{ method: 'POST', headers: \{ 'x-dash-request': '1' \} \}\)/);
  const save = html.slice(html.indexOf("$('btnSave').addEventListener"));
  assert.ok(save.indexOf('if (!pw)') < save.indexOf("fetch('/api/login'"), 'guardar vazio deve parar antes do pedido');
  assert.ok(!/localStorage\.setItem\('pw'|sessionStorage\.setItem\('pw'/.test(html));
  assert.match(html, /localStorage\.removeItem\('pw'\)/);
});
