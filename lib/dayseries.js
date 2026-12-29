// N151: série diária absoluta Europe/Lisbon (23/24/25h DST), buckets
// esperados de 5 min, cobertura e lacunas explícitas, sem interpolar.
function tzOffset(utcMs, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs;
}
function localMidnightMs(date, tz) {
  const guess = Date.parse(date + 'T00:00:00Z');
  let begin = guess - tzOffset(guess, tz);
  begin = guess - tzOffset(begin, tz); // refina junto a transições
  return begin;
}
function nextDate(date) {
  const d = new Date(Date.parse(date + 'T00:00:00Z') + 86400000);
  return d.toISOString().slice(0, 10);
}
function dayRangeMs(date, tz) {
  const begin = localMidnightMs(date, tz);
  const end = localMidnightMs(nextDate(date), tz) - 1000;
  return [begin, end];
}
function localLabel(ms, tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  return f.format(new Date(ms));
}
// Buckets esperados: instantes absolutos cada 5 min no dia local.
function expectedBuckets(date, tz) {
  const [begin, end] = dayRangeMs(date, tz);
  const out = [];
  for (let ms = begin; ms <= end; ms += 300000) out.push({ ms, t: localLabel(ms, tz), iso: new Date(ms).toISOString() });
  return out;
}
// Agrupa pontos Fox (timestamp local ingénuo) nos buckets esperados.
// Hora duplicada de outono: ocorrências por ordem cronológica ocupam
// buckets distintos. Hora inexistente de primavera: invalid explícito.
function bucketDay(series, date, tz) {
  const buckets = expectedBuckets(date, tz);
  const byLabel = new Map();
  buckets.forEach((b, i) => { if (!byLabel.has(b.t)) byLabel.set(b.t, []); byLabel.get(b.t).push(i); });
  const acc = buckets.map(() => ({}));
  const invalid = []; let sawDuplicateGlobal = false;
  for (const [name, pts] of Object.entries(series)) {
    const valid = [];
    for (const p of pts) {
      if (typeof p.v !== 'number' || !isFinite(p.v) || p.v < 0) { invalid.push({ variable: name, time: p.t, reason: 'valor não-finito ou negativo' }); continue; }
      if (String(p.t).slice(0, 10) !== date) { invalid.push({ variable: name, time: p.t, reason: 'data do ponto diferente do dia pedido' }); continue; }
      const hh = p.t.slice(11, 13), mm = Math.floor(+p.t.slice(14, 16) / 5) * 5;
      const label = `${hh}:${String(mm).padStart(2, '0')}`;
      const candidates = byLabel.get(label);
      if (!candidates) { invalid.push({ variable: name, time: p.t, reason: 'hora local inexistente ou fora do dia' }); continue; }
      valid.push({ p, label, candidates, minute: p.t.slice(11, 16) });
    }
    // Hora duplicada: só o recuo cronológico prova a segunda passagem.
    // Duplicado exato adjacente/ordenado pode ser registo repetido da
    // mesma passagem e fica ambíguo fora dos buckets.
    const occurrenceOf = new Map();
    let run = 0; let prevDupMinute = null; let sawAfterDuplicate = false;
    const dupValid = valid.filter(v => v.candidates.length > 1);
    const runs = [[], []];
    let dupInvalid = false;
    for (const v of valid) {
      if (v.candidates.length === 1) {
        if (dupValid.length && v.minute > dupValid[0].minute) sawAfterDuplicate = true;
        continue;
      }
      if (sawAfterDuplicate) dupInvalid = true;
      if (prevDupMinute !== null && v.minute < prevDupMinute) run++;
      if (run > 1) { invalid.push({ variable: name, time: v.p.t, reason: 'terceira passagem duplicada sem prova' }); continue; }
      if (runs[run].some(x => x.minute === v.minute)) {
        invalid.push({ variable: name, time: v.p.t, reason: 'duplicado exato na mesma passagem' });
        continue;
      }
      runs[run].push(v); prevDupMinute = v.minute;
    }
    if (runs[1].length && !dupInvalid) {
      runs.forEach((r, i) => r.forEach(v => occurrenceOf.set(v, i)));
    } else if (dupValid.length) {
      sawDuplicateGlobal = true;
      for (const v of [...runs[0], ...runs[1]]) invalid.push({ variable: name, time: v.p.t, reason: 'hora duplicada ambígua: segunda passagem sem prova cronológica, fora dos buckets' });
    }
    for (const v of valid) {
      let idx;
      if (v.candidates.length > 1) {
        if (!occurrenceOf.has(v)) continue; // ambíguo/excesso fora dos buckets
        idx = v.candidates[occurrenceOf.get(v)];
      } else idx = v.candidates[0];
      const cell = (acc[idx][name] = acc[idx][name] || { s: 0, n: 0, minutes: new Set(), aligned: false });
      cell.s += v.p.v; cell.n++; cell.minutes.add(v.minute);
      if (v.minute === v.label) cell.aligned = true;
    }
  }
  const col = name => acc.some(a => a[name]) ? acc.map(a => a[name] ? +(a[name].s / a[name].n).toFixed(3) : null) : null;
  const coverage = {};
  for (const name of ['generationPower', 'loadsPower', 'gridConsumptionPower', 'feedinPower']) {
    const cells = acc.map(a => a[name]).filter(Boolean);
    const received = cells.length;
    const samples = cells.reduce((n, c) => n + c.n, 0);
    const minDensity = received ? Math.min(...cells.map(c => c.minutes.size)) : 0;
    const aligned = cells.filter(c => c.aligned).length;
    coverage[name] = {
      expected: buckets.length, received, samples, minDensity, aligned,
      cadenceMinutes: 5,
      // Cadência real Fox history: amostras de 5 em 5 min. Completo exige
      // amostra alinhada no início de cada bucket esperado; ponto fora de
      // cadência não prova cobertura. Sem limiar inventado.
      complete: received === buckets.length && aligned === buckets.length,
    };
  }
  return {
    t: buckets.map(b => b.t), tIso: buckets.map(b => b.iso),
    gen: col('generationPower'), load: col('loadsPower'),
    grid: col('gridConsumptionPower'), feedin: col('feedinPower'),
    coverage, invalid, duplicateAmbiguous: sawDuplicateGlobal,
    dayHours: buckets.length / 12,
  };
}
const kwhComplete = (a, complete) => (a && complete && a.every(v => isFinite(v) && v >= 0))
  ? +(a.reduce((s, v) => s + v, 0) * 5 / 60).toFixed(2) : null; // sem clamp
module.exports = { tzOffset, dayRangeMs, expectedBuckets, bucketDay, kwhComplete };
