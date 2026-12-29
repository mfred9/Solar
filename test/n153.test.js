// N153: reconciliação sintética, sem dados reais.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { reconcileFatura, reconcileExcedente } = require('../lib/reconcile');

test('fatura normal, desconto/crédito e taxa ausente não é zero', () => {
  const ok = reconcileFatura({ kwh: 100, en: 20, pot: 10, tax: 2, iva: 7.36, total: 39.36 });
  assert.equal(ok.reconciled, true);
  const credit = reconcileFatura({ kwh: 100, en: 20, pot: 10, tax: -2, iva: 6.44, total: 34.44 });
  assert.deepEqual(credit.credits, ['tax']);
  assert.equal(credit.reconciled, true);
  const missing = reconcileFatura({ kwh: 100, en: 20, pot: 10, iva: 6.9, total: 36.9 });
  assert.equal(missing.complete, false);
  assert.deepEqual(missing.missing, ['tax']);
  assert.equal(missing.sum, null);
});

test('divergência 0,01 dentro da tolerância, 0,02 fora', () => {
  const base = { kwh: 100, en: 20, pot: 10, tax: 2, iva: 7.36 };
  assert.equal(reconcileFatura({ ...base, total: 39.35 }).reconciled, true);
  const out = reconcileFatura({ ...base, total: 39.34 });
  assert.equal(out.reconciled, false);
  assert.equal(out.divergence, 0.02);
  assert.equal(out.tolerance, 0.01);
});

test('excedente kWh×preço, repetidas e divergente', () => {
  const line = { ini: '2026-01-01', fim: '2026-01-31', kwh: 100, p: 0.03, v: 3 };
  assert.equal(reconcileExcedente([line]).reconciled, true);
  assert.deepEqual(reconcileExcedente([line, { ...line }]).repeated, [1]);
  const div = reconcileExcedente([{ ...line, v: 2.98 }]);
  assert.deepEqual(div.divergent, [0]);
  assert.equal(div.reconciled, false);
});

test('APIs exigem confirmação e UI explicita tolerância', () => {
  const fatura = fs.readFileSync(path.join(__dirname, '..', 'api/fatura.js'), 'utf8');
  const excedente = fs.readFileSync(path.join(__dirname, '..', 'api/excedente.js'), 'utf8');
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(fatura, /needsConfirmation: true/);
  assert.match(excedente, /needsConfirmation: true/);
  assert.match(index, /tolerância 0,01 €/);
});

test('UI confirma divergência explicitamente; cancelar não grava', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(index, /postWithConfirmation\('\/api\/fatura', b\)/);
  assert.match(index, /postWithConfirmation\('\/api\/excedente'/);
  assert.match(index, /confirmDivergence: true/);
  assert.match(index, /Cancelado: nada foi guardado/);
  assert.match(index, /needsConfirmation/);
});
