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

test('parser: ausência não é zero, zero real encontrado, derivado/ambíguo explícitos', () => {
  const Fatura = require('../fatura.js');
  const head = 'Período de faturação: 1 de janeiro a 31 de janeiro 2026\n';
  const missing = Fatura.parseFatura(head + '100,00 kWh 0,2000 € 20,00 €\nA Total 30,00 € sem IVA\nQuanto tenho a pagar? 39,36 €');
  assert.equal(missing.tax, null);
  assert.equal(missing.componentes.tax, 'ausente');
  assert.equal(missing.componentes.pot, 'derivado');
  const zero = Fatura.parseFatura(head + '100,00 kWh 0,2000 € 20,00 €\n30 dias 0,3000 € 10,00 €\n' +
    'DGEG 1 mes 0,00 € 0,00 €\nIEC 100,00 kWh 0,0010 € 0,10 €\nContribuição Audiovisual 1 mes 2,85 € 2,85 €\nQuanto tenho a pagar? 39,36 €');
  assert.equal(zero.componentes.tax, 'encontrado');
  assert.equal(zero.tax, 2.95);
  assert.equal(zero.componentes.iva, 'derivado');
  const amb = Fatura.parseFatura(head + 'Quanto tenho a pagar? 10,00 €\nQuanto tenho a pagar? 11,00 €');
  assert.equal(amb.total, null);
  assert.equal(amb.componentes.total, 'ambíguo');
  const credit = Fatura.parseFatura(head + '-10,00 kWh 0,2000 € -2,00 €');
  assert.equal(credit.en, -2);
  const excAmb = Fatura.parseExcedente('Fatura FT A.1/1 de 01/02/2026\nExcedente 2026-01-01 2026-01-31 10,00 0,03 € 0,30 € 9,99 €');
  assert.equal(excAmb.lines.length, 0);
  assert.match(excAmb.avisos.join(' '), /ambígua/);
  const excNone = Fatura.parseExcedente('Fatura FT A.1/1 de 01/02/2026');
  assert.equal(excNone.total, null);
  assert.equal(excNone.kwh, null);
});
