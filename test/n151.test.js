// N151: DST Europe/Lisbon, lacunas e duplicados (sintético).
const test = require('node:test');
const assert = require('node:assert');
const { expectedBuckets, bucketDay, kwhComplete } = require('../lib/dayseries');
const TZ = 'Europe/Lisbon';
const pts = (date, labels, v = 1) => labels.map(t => ({ t: `${date} ${t}`, v }));

test('dias DST 23/25h e normal 24h, buckets esperados', () => {
  assert.equal(expectedBuckets('2026-03-29', TZ).length, 276);
  assert.equal(expectedBuckets('2026-10-25', TZ).length, 300);
  assert.equal(expectedBuckets('2026-06-15', TZ).length, 288);
  const autumn = expectedBuckets('2026-10-25', TZ).filter(b => b.t === '01:00');
  assert.equal(autumn.length, 2);
  assert.notEqual(autumn[0].iso, autumn[1].iso);
  assert.equal(expectedBuckets('2026-03-29', TZ).some(b => b.t === '01:00'), false);
});

test('duplicado outono distinto por ordem; inexistente primavera explícito', () => {
  const x = bucketDay({ generationPower: [
    { t: '2026-10-25 01:00', v: 1 }, { t: '2026-10-25 01:55', v: 1 },
    { t: '2026-10-25 01:00', v: 3 }, { t: '2026-10-25 01:55', v: 3 },
  ] }, '2026-10-25', TZ);
  const idx = x.t.map((t, i) => t === '01:00' ? i : -1).filter(i => i >= 0);
  assert.equal(x.gen[idx[0]], 1); assert.equal(x.gen[idx[1]], 3);
  const y = bucketDay({ generationPower: pts('2026-03-29', ['01:30']) }, '2026-03-29', TZ);
  assert.equal(y.invalid.length, 1);
  assert.match(y.invalid[0].reason, /inexistente/);
});

test('lacuna/null cobertura e kwh incompleto null, completo soma', () => {
  const x = bucketDay({ generationPower: pts('2026-06-15', ['00:00', '00:10']) }, '2026-06-15', TZ);
  assert.equal(x.t.length, 288);
  assert.equal(x.gen[1], null);
  assert.deepEqual(x.coverage.generationPower, { expected: 288, received: 2, complete: false });
  assert.equal(kwhComplete(x.gen, false), null);
  assert.equal(kwhComplete(Array(288).fill(1), true), 24);
});

test('N174 outono minuto a minuto segunda passagem; N175 inválidos não contam cobertura', () => {
  const labels = ['01:00','01:05','01:55'];
  const x = bucketDay({ generationPower: [
    ...pts('2026-10-25', labels, 1), ...pts('2026-10-25', labels, 3),
    { t: '2026-10-25 02:00', v: NaN }, { t: '2026-10-25 02:05', v: -1 },
  ] }, '2026-10-25', TZ);
  for (const label of labels) {
    const idx = x.t.map((t, i) => t === label ? i : -1).filter(i => i >= 0);
    assert.equal(x.gen[idx[0]], 1); assert.equal(x.gen[idx[1]], 3);
  }
  assert.equal(x.invalid.length, 2);
  assert.equal(x.coverage.generationPower.received, 6);
});
