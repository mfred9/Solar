// N152 (A7): parser E-Redes robusto — sem zeros silenciosos, estado por
// cabeçalho, duplicados/lacunas listados, DST 92/96/100.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseEredes } = require('../eredes');

const HEAD = ['Data', 'Hora', 'Consumo medido (kW)', 'Estado', 'Injeção na rede medida (kW)', 'Estado'];
const fmt = (m) => m === 1440 ? '00:00' :
  String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const nextDay = (date) => new Date(Date.parse(date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);

// etiquetas esperadas: 96 normais; primavera salta 01:15–02:00 (92);
// outono repete 01:15–02:00 (100)
function labels(kind) {
  const all = []; for (let m = 15; m <= 1440; m += 15) all.push(m);
  if (kind === 'spring') return all.filter(m => m < 75 || m > 120);
  if (kind === 'autumn') { const o = []; for (const m of all) { o.push(m); if (m === 120) o.push(75, 90, 105, 120); } return o; }
  return all;
}
function dayRows(date, kind = 'normal', mutate) {
  return labels(kind).map((m, idx) => {
    const row = [m === 1440 ? nextDay(date).replace(/-/g, '/') : date.replace(/-/g, '/'),
      fmt(m), idx / 100, 'Real', 0, 'Real'];
    if (mutate) mutate(row, idx, m);
    return row;
  });
}

test('válido normal e DST: 96/92/100 intervalos na ordem certa', () => {
  const normal = parseEredes([HEAD, ...dayRows('2026-01-15')]);
  assert.equal(normal.length, 1); assert.deepEqual(normal.rejected, []);
  assert.equal(normal[0].date, '2026-01-15'); assert.equal(normal[0].c.length, 96);
  assert.equal(normal[0].s, 'R'); assert.equal(normal[0].c[95], 0.95);

  const spring = parseEredes([HEAD, ...dayRows('2026-03-29', 'spring')]);
  assert.equal(spring[0].c.length, 92); assert.deepEqual(spring.rejected, []);

  const autumn = parseEredes([HEAD, ...dayRows('2026-10-25', 'autumn')]);
  assert.equal(autumn[0].c.length, 100); assert.deepEqual(autumn.rejected, []);
  // hora repetida mantém a ordem do ficheiro (1.ª e 2.ª passagem distintas)
  assert.deepEqual(autumn[0].c.slice(4, 12), [0.04, 0.05, 0.06, 0.07, 0.08, 0.09, 0.10, 0.11]);
});

test('célula texto/vazia/inválida rejeita o dia listado, nunca vira zero; fronteiras', () => {
  for (const bad of ['abc', '', null, undefined, -1, 100, '1abc', NaN, Infinity]) {
    const rows = dayRows('2026-01-15', 'normal', (r, idx) => { if (idx === 10) r[2] = bad; });
    const out = parseEredes([HEAD, ...rows, ...dayRows('2026-01-16')]);
    assert.equal(out.length, 1, String(bad)); // dia válido continua
    assert.equal(out[0].date, '2026-01-16');
    assert.equal(out.rejected.length, 1);
    assert.equal(out.rejected[0].date, '2026-01-15');
    assert.match(out.rejected[0].reason, /valor inválido às 02:45/);
  }
  // fronteiras válidas: 0, 99.999 e texto numérico completo com vírgula
  const ok = parseEredes([HEAD, ...dayRows('2026-01-15', 'normal', (r, idx) => {
    if (idx === 0) r[2] = 0; if (idx === 1) r[2] = 99.999; if (idx === 2) r[2] = '1,5';
  })]);
  assert.deepEqual(ok.rejected, []); assert.equal(ok[0].c[2], 1.5);
});

test('duplicado e lacuna listados; duplicado que compensa lacuna não desloca o dia', () => {
  const rows = dayRows('2026-01-15');
  const dupGap = [...rows.slice(0, 20), rows[19], ...rows.slice(21)]; // 96 linhas, 1 dup + 1 lacuna
  const out = parseEredes([HEAD, ...dupGap]);
  assert.equal(out.length, 0);
  assert.match(out.rejected[0].reason, /lacunas: faltam 1 intervalos \(05:15\)/);
  assert.match(out.rejected[0].reason, /duplicados: 1 intervalos a mais \(05:00\)/);

  const gapOnly = parseEredes([HEAD, ...rows.slice(1)]);
  assert.equal(gapOnly.length, 0);
  assert.match(gapOnly.rejected[0].reason, /lacunas: faltam 1 intervalos \(00:15\)/);
});

test('coluna extra/reordenada e estado por cabeçalho; estado ausente rejeita', () => {
  // injeção primeiro, coluna extra entre consumo e o seu estado,
  // cabeçalhos com caixa/acentos/espaços diferentes
  const head = [' hora ', 'INJEÇÃO NA REDE MEDIDA (kW)', 'Estado', 'Data', 'Consumo medido (kW)', 'Contador', 'estado'];
  const rows = labels('normal').map((m, idx) => [
    fmt(m), 0, 'Estimado', m === 1440 ? '2026/01/16' : '2026/01/15', idx / 100, 'X123', 'Real']);
  const out = parseEredes([head, ...rows]);
  assert.deepEqual(out.rejected, []);
  assert.equal(out[0].s, 'E'); // estado da injeção é Estimado, localizado pelo cabeçalho
  assert.equal(out[0].c[95], 0.95);

  // sem coluna de estado: erro acionável, não assume Real/Estimado
  assert.throws(() => parseEredes([
    ['Data', 'Hora', 'Consumo medido', '', 'Injeção na rede medida', ''],
    ...dayRows('2026-01-15')]), /coluna «Estado»/);
  // estado vazio/inválido numa linha: dia rejeitado listado
  const badState = parseEredes([HEAD, ...dayRows('2026-01-15', 'normal', (r, idx) => { if (idx === 3) r[3] = ''; })]);
  assert.equal(badState.length, 0);
  assert.match(badState.rejected[0].reason, /estado inválido\/ausente às 01:00/);
  // cabeçalho obrigatório duplicado: ambíguo
  assert.throws(() => parseEredes([[...HEAD, 'Data'], ...dayRows('2026-01-15')]), /ambíguo/);
});

test('data/hora estritas e linha incompleta; vazias/rodapé ignorados', () => {
  const one = (d, h) => [HEAD, [d, h, 1, 'Real', 0, 'Real']];
  assert.throws(() => parseEredes(one('2026/2/01', '00:15')), /Data\/hora inválida/);
  assert.throws(() => parseEredes(one('2026/01/15', '00:07')), /Data\/hora inválida/);
  assert.throws(() => parseEredes(one('2026/01/15', '00:15:30')), /Data\/hora inválida/);
  assert.throws(() => parseEredes([HEAD, ['', '', 1, 'Real', 0, 'Real']]), /incompleta/);
  const out = parseEredes([HEAD, ...dayRows('2026-01-15'), [], ['Total', '', '', '', '', '']]);
  assert.equal(out.length, 1); assert.deepEqual(out.rejected, []);
  // UI mostra os dias rejeitados pelo parser com o motivo
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /days\.rejected/);
});
