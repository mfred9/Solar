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
