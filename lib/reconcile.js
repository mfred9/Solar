// N153: reconciliação fatura/excedente. Tolerância provisória explicitada
// de 1 cêntimo; decisão final do Fred pendente, sem interpolar/assumir.
const TOLERANCE_EUR = 0.01;
const cents = v => Math.round(v * 100);
const isNum = v => typeof v === 'number' && isFinite(v);

function reconcileFatura(b) {
  const fields = ['kwh', 'en', 'pot', 'tax', 'iva', 'total'];
  const found = fields.filter(k => isNum(b[k]));
  const missing = fields.filter(k => !isNum(b[k])); // ausência não é zero
  const credits = ['en', 'pot', 'tax', 'iva'].filter(k => isNum(b[k]) && b[k] < 0);
  if (missing.length) return { complete: false, found, missing, credits, sum: null, divergence: null, tolerance: TOLERANCE_EUR };
  const sum = +(b.en + b.pot + b.tax + b.iva).toFixed(2);
  const divergence = +((cents(sum) - cents(b.total)) / 100).toFixed(2);
  return {
    complete: true, found, missing, credits, sum, divergence,
    tolerance: TOLERANCE_EUR,
    reconciled: Math.abs(cents(sum) - cents(b.total)) <= cents(TOLERANCE_EUR),
  };
}

function reconcileExcedente(lines) {
  const seen = new Map(); const repeated = []; const divergent = [];
  let expectedTotalCents = 0; let valueTotalCents = 0;
  lines.forEach((l, i) => {
    const key = [l.ini, l.fim, l.kwh, l.p, l.v].join('|');
    if (seen.has(key)) repeated.push(i); else seen.set(key, i);
    const expected = Math.round(l.kwh * l.p * 100);
    expectedTotalCents += expected; valueTotalCents += cents(l.v);
    if (Math.abs(expected - cents(l.v)) > cents(TOLERANCE_EUR)) divergent.push(i);
  });
  const divergence = +((expectedTotalCents - valueTotalCents) / 100).toFixed(2);
  return {
    repeated, divergent, divergence, tolerance: TOLERANCE_EUR,
    reconciled: !repeated.length && !divergent.length &&
      Math.abs(expectedTotalCents - valueTotalCents) <= cents(TOLERANCE_EUR),
  };
}
module.exports = { TOLERANCE_EUR, reconcileFatura, reconcileExcedente };
