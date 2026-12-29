// N155: erros seguros/observabilidade sintéticos.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { redact, internal, upstream, correlationId } = require('../lib/errors');

const mockRes = () => ({ statusCode: null, body: null,
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test('500/502 com código/correlation id, sem segredo no cliente nem no log', () => {
  process.env.FOX_API_KEY = 'segredo-sintetico-123';
  const logs = []; const orig = console.error; console.error = s => logs.push(s);
  try {
    const res = mockRes();
    internal({ url: '/api/fatura', headers: {} }, res, new Error('DB falhou token=segredo-sintetico-123'));
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, 'internal_error');
    assert.ok(res.body.correlationId);
    assert.doesNotMatch(JSON.stringify(res.body), /segredo/);
    const res2 = mockRes();
    upstream({ url: '/api/fox', headers: { 'x-correlation-id': 'corr-12345678' } }, res2, 'Fox errno 1 segredo-sintetico-123');
    assert.equal(res2.statusCode, 502);
    assert.equal(res2.body.code, 'upstream_unavailable');
    assert.equal(res2.body.correlationId, 'corr-12345678');
  } finally { console.error = orig; delete process.env.FOX_API_KEY; }
  assert.equal(logs.length, 2);
  for (const l of logs) {
    const j = JSON.parse(l);
    assert.ok(j.correlationId && j.route && j.status && j.code);
    assert.doesNotMatch(l, /segredo-sintetico/);
  }
});

test('redact e correlation id inválido regenerado', () => {
  assert.doesNotMatch(redact('password=abc123 Bearer xyz'), /abc123|xyz/);
  assert.notEqual(correlationId({ headers: { 'x-correlation-id': '!!' } }), '!!');
});

test('Fox não expõe env/corpo/msg upstream; APIs usam helper', () => {
  const fox = fs.readFileSync(path.join(__dirname, '..', 'lib/fox.js'), 'utf8');
  assert.doesNotMatch(fox, /Falta na Vercel|text\.slice|j\.msg|e\.message/);
  for (const f of ['backup', 'data', 'excedente', 'fatura', 'potencia', 'upload']) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'api', f + '.js'), 'utf8'), /internal\(req, res, e\)/);
  }
  for (const f of ['fox', 'solar']) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'api', f + '.js'), 'utf8'), /upstream\(req, res, r\.error\)/);
  }
});

test('log sem query/causa livre, duração não null, wrap exceção, 4xx/UI correlation', async () => {
  const { wrap, sendError, routeOf } = require('../lib/errors');
  assert.equal(routeOf('/api/fatura?ini=2026-01-01&token=x'), '/api/fatura');
  const logs = []; const orig = console.error; console.error = s => logs.push(s);
  try {
    const h = wrap(async () => { throw new Error('fatura 2026-01-01 valor 99 cookie=abc Basic xyz https://u:p@host/'); });
    const res = mockRes();
    await h({ url: '/api/fox?token=segredo', headers: {} }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, 'internal_error');
    const res4 = mockRes();
    sendError({ url: '/api/data?x=1', headers: {} }, res4, 400, 'validation_error', 'Pedido inválido.');
    assert.equal(res4.body.code, 'validation_error');
    assert.ok(res4.body.correlationId);
  } finally { console.error = orig; }
  const j = JSON.parse(logs[0]);
  assert.equal(j.route, '/api/fox');
  assert.equal(typeof j.durationMs, 'number');
  assert.doesNotMatch(logs[0], /2026-01-01|cookie|Basic|u:p|token=segredo/);
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(index, /ref\. \$\{j\.correlationId\}/);
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'api'))) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'api', f), 'utf8');
    assert.match(src, /module\.exports = wrap\(handler\)/, f);
    assert.doesNotMatch(src, /res\.status\(4\d\d\)\.json/, f);
  }
});

test('4xx detalhe seguro data/ano, segredo não ecoa', () => {
  const { safeValue } = require('../lib/errors');
  assert.equal(safeValue('2026-02-29'), '2026-02-29');
  assert.equal(safeValue('2026'), '2026');
  assert.equal(safeValue('token-segredo'), '[inválido]');
  const fox = fs.readFileSync(path.join(__dirname, '..', 'api/fox.js'), 'utf8');
  assert.match(fox, /year: \$\{safeValue/);
});
