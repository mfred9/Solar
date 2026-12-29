// N147: headers/CSP API-auth-erro e dependências da página (sintético).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { API_CSP, applyApiHeaders } = require('../lib/headers');
const auth = require('../lib/auth');

const fakeRes = () => ({
  statusCode: 0, body: null, headers: {},
  setHeader(k, v) { this.headers[k] = v; },
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
});
function assertApiHeaders(res) {
  assert.equal(res.headers['Content-Security-Policy'], API_CSP);
  assert.match(API_CSP, /default-src 'none'/);
  assert.match(API_CSP, /frame-ancestors 'none'/);
  assert.match(API_CSP, /object-src 'none'/);
  assert.match(API_CSP, /base-uri 'none'/);
  assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(API_CSP));
  assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(res.headers['Referrer-Policy'], 'no-referrer');
  assert.match(res.headers['Permissions-Policy'], /camera=\(\)/);
  assert.match(res.headers['Permissions-Policy'], /geolocation=\(\)/);
  assert.equal(res.headers['X-Frame-Options'], 'DENY');
  assert.equal(res.headers['Cache-Control'], 'no-store');
}

test('applyApiHeaders: CSP restritiva, nosniff, referrer, permissions, frame, no-store', () => {
  const res = fakeRes(); applyApiHeaders(res); assertApiHeaders(res);
});

test('auth deny/login/logout levam headers; fail-closed preservado', async () => {
  const store = { get: async () => null, set: async () => {}, eval: async () => [1, 0, 0] };
  const env = { DASH_PASSWORD: 'pw-sintetica', DASH_SESSION_SECRET: 'segredo-sintetico-com-mais-de-32-caracteres' };
  const a = auth.createAuth({ getStore: async () => store, env });
  const req = { method: 'GET', url: '/api/data', headers: { 'x-real-ip': '203.0.113.7' } };
  const denied = fakeRes();
  assert.equal(await a.authOk(req, denied), false);
  assert.equal(denied.statusCode, 401); assertApiHeaders(denied);
  const noEnv = auth.createAuth({ getStore: async () => store, env: {} });
  const closed = fakeRes();
  assert.equal(await noEnv.authOk(req, closed), false);
  assert.equal(closed.statusCode, 401); assertApiHeaders(closed);
  const out = fakeRes();
  await a.logout({ method: 'POST', url: '/api/logout', headers: {} }, out);
  assertApiHeaders(out); assert.match(out.headers['Set-Cookie'], /Max-Age=0/);
});

test('página: dependências permitidas mínimas, sem iframe/object, script sem unsafe-inline', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
  assert.ok(!/<iframe|<object|<embed/i.test(html));
  const hosts = [...html.matchAll(/https:\/\/([a-z0-9.-]+)/gi)].map(m => m[1]);
  assert.deepEqual([...new Set(hosts)].sort(), [
    'cdn.sheetjs.com', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com',
  ]);
  // PDF/gráficos preservados: pdf.js SRI->blob e Chart.js SRI.
  assert.match(html, /pdf\.min\.mjs/); assert.match(html, /chart\.umd\.min\.js/);
  assert.match(html, /worker-src 'self' blob:/);
});

test('todas as APIs aplicam headers; sem erro interno nem cache privada', () => {
  const dir = path.join(__dirname, '..', 'api');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort();
  assert.deepEqual(files, ['backup.js','data.js','excedente.js','fatura.js','fox.js','login.js','logout.js','potencia.js','solar.js','status.js','upload.js']);
  for (const f of files) {
    const s = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.match(s, /applyApiHeaders\(res\)/, f);
    assert.ok(!/error: e\.message|error: r\.error|text: e\.message|text: r\.error/.test(s), f);
    assert.ok(!/Cache-Control.*private/.test(s), f);
  }
});

test('vercel.json: headers HTTP só página, CSP meta + frame-ancestors', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  assert.deepEqual(cfg.headers.map(h => h.source), ['/(.*)', '/((?!api/).*)']);
  for (const rule of cfg.headers) {
    const h = Object.fromEntries(rule.headers.map(x => [x.key, x.value]));
    if (rule.source === '/(.*)') assert.equal(h['Content-Security-Policy'], undefined);
    else assert.match(h['Content-Security-Policy'], /default-src 'self'/);
    if (rule.source === '/(.*)') { assert.equal(h['X-Content-Type-Options'], 'nosniff'); continue; }
    assert.match(h['Content-Security-Policy'], /frame-ancestors 'none'/);
    assert.match(h['Content-Security-Policy'], /base-uri 'none'/);
    assert.match(h['Content-Security-Policy'], /form-action 'none'/);
    assert.match(h['Content-Security-Policy'], /object-src 'none'/);
    assert.ok(!/script-src[^;]*unsafe-inline/.test(h['Content-Security-Policy']));
    assert.equal(h['X-Content-Type-Options'], 'nosniff');
    assert.equal(h['Referrer-Policy'], 'no-referrer');
    assert.equal(h['X-Frame-Options'], 'DENY');
  }
});
