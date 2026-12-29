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
  assert.equal(x.coverage.generationPower.expected, 288); assert.equal(x.coverage.generationPower.received, 2); assert.equal(x.coverage.generationPower.complete, false);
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

test('N174b data do ponto, ambiguidade duplicada, densidade e kWh sem clamp', () => {
  const wrong = bucketDay({ generationPower: [{ t: '2026-06-16 00:00', v: 1 }, { t: '2026-06-15 23:59', v: 2 }] }, '2026-06-15', TZ);
  assert.equal(wrong.invalid.length, 1); assert.match(wrong.invalid[0].reason, /data do ponto/);
  assert.equal(wrong.gen[287], 2);
  const amb = bucketDay({ generationPower: pts('2026-10-25', ['00:55', '01:00', '02:00']) }, '2026-10-25', TZ);
  assert.equal(amb.duplicateAmbiguous, true);
  assert.equal(amb.coverage.generationPower.complete, false);
  // Cadência real Fox: amostra de 5 em 5 min alinhada é completa;
  // amostras fora de cadência não provam cobertura.
  const sparse = bucketDay({ generationPower: expectedBuckets('2026-06-15', TZ).map(b => ({ t: `2026-06-15 ${b.t}`, v: 1 })) }, '2026-06-15', TZ);
  assert.equal(sparse.coverage.generationPower.aligned, 288);
  assert.equal(sparse.coverage.generationPower.complete, true);
  const off = bucketDay({ generationPower: expectedBuckets('2026-06-15', TZ).map(b => ({ t: `2026-06-15 ${b.t.slice(0,3)}${String(+b.t.slice(3)+3).padStart(2,'0')}`, v: 1 })) }, '2026-06-15', TZ);
  assert.equal(off.coverage.generationPower.received, 288);
  assert.equal(off.coverage.generationPower.aligned, 0);
  assert.equal(off.coverage.generationPower.complete, false);
  assert.equal(kwhComplete([1, -1], true), null);
  assert.equal(kwhComplete([1, NaN], true), null);
});

test('API day: carga estimada rotulada, negativo vira lacuna, fronteira', async () => {
  const Module = require('node:module');
  const orig = Module._load;
  const series = {
    generationPower: [{ t: '2026-06-15 00:00', v: 1 }, { t: '2026-06-15 00:05', v: 0 }],
    gridConsumptionPower: [{ t: '2026-06-15 00:00', v: 0.5 }, { t: '2026-06-15 00:05', v: 0 }],
    feedinPower: [{ t: '2026-06-15 00:00', v: 0.2 }, { t: '2026-06-15 00:05', v: 1 }],
  };
  Module._load = function (req, ...a) {
    if (req.endsWith('lib/db')) return { authOk: async () => true };
    if (req.endsWith('lib/fox')) return { foxHistory: async () => ({ ok: true, series }), foxGeneration: async () => ({}) };
    return orig.call(this, req, ...a);
  };
  delete require.cache[require.resolve('../api/solar')];
  const handler = require('../api/solar');
  Module._load = orig;
  let body; const res = { setHeader() {}, status(c) { this.c = c; return this; }, json(b) { body = b; return this; } };
  await handler({ query: { action: 'day', date: '2026-06-15' } }, res);
  assert.equal(res.c, 200);
  assert.equal(body.loadEstimated, true);
  assert.match(body.loadFormula, /estimativa/);
  assert.equal(body.load[0], 1.3);
  assert.equal(body.load[1], null); // negativo sem clamp
  assert.equal(body.kwh.load, null);
  assert.ok(body.incompleteReason);
});

test('duplicado exato mesma passagem não assume segunda; só recuo prova', () => {
  const sorted = bucketDay({ generationPower: [
    { t: '2026-10-25 01:00', v: 1 }, { t: '2026-10-25 01:00', v: 3 },
    { t: '2026-10-25 01:05', v: 1 }, { t: '2026-10-25 01:05', v: 3 },
  ] }, '2026-10-25', TZ);
  assert.equal(sorted.duplicateAmbiguous, true);
  assert.equal(sorted.gen, null); // ambíguos fora dos buckets
  const chrono = bucketDay({ generationPower: [
    { t: '2026-10-25 01:00', v: 1 }, { t: '2026-10-25 01:05', v: 1 },
    { t: '2026-10-25 01:00', v: 3 }, { t: '2026-10-25 01:05', v: 3 },
  ] }, '2026-10-25', TZ);
  const idx = chrono.t.map((t, i) => t === '01:00' ? i : -1).filter(i => i >= 0);
  assert.equal(chrono.gen[idx[0]], 1); assert.equal(chrono.gen[idx[1]], 3);
  const amb = bucketDay({ generationPower: pts('2026-10-25', ['01:00']) }, '2026-10-25', TZ);
  assert.equal(amb.duplicateAmbiguous, true);
  assert.equal(amb.gen, null);
});

test('fronteiras, nulls e regressão dia normal', () => {
  const x = bucketDay({ generationPower: [
    { t: '2026-06-15 00:00', v: 1 }, { t: '2026-06-15 23:55', v: 2 },
    { t: '2026-06-15 12:00', v: null }, { t: '2026-06-16 00:00', v: 9 },
  ] }, '2026-06-15', TZ);
  assert.equal(x.t.length, 288); assert.equal(x.dayHours, 24);
  assert.equal(x.gen[0], 1); assert.equal(x.gen[287], 2);
  assert.equal(x.invalid.length, 2);
  assert.equal(x.coverage.generationPower.complete, false);
  assert.equal(kwhComplete(x.gen, x.coverage.generationPower.complete), null);
});
