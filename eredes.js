// Leitura do Excel «Dados de Energia» do Balcão Digital da E-Redes.
// Funciona no browser (window.parseEredes) e em Node (module.exports).
//
// N152 (A7): parser robusto — nunca converter falha em zero/válido silencioso.
// - Cabeçalhos normalizados (espaços/caixa/acentos) e obrigatórios, sem
//   duplicados ambíguos; colunas extra/reordenadas são aceites.
// - O estado (Real/Estimado) é localizado pelo cabeçalho «Estado», nunca
//   pela posição assumida a seguir ao valor; sem coluna de estado o
//   ficheiro é rejeitado com erro acionável.
// - Número inválido (texto, vazio, negativo, fora de gama) rejeita o dia,
//   listado em `rejected` com motivo; não vira 0.
// - Data/hora estritas (AAAA/MM/DD real, HH:MM em intervalos de 15 min).
// - Duplicados e lacunas por dia são listados em `rejected`; o dia não é
//   devolvido deslocado nem apresentado como completo. Dias válidos do
//   mesmo ficheiro continuam a ser devolvidos (comportamento atual do
//   upload, que já rejeitava dias incompletos um a um). Rejeitar o
//   ficheiro inteiro vs dias válidos e tolerância a lacunas são decisões
//   do Fred (§18) ainda não tomadas — não são assumidas aqui.
// Devolve [{date, c:[...], i:[...], s:'R'|'E'}] com `.rejected` =
// [{date, reason}] dos dias rejeitados.
(function (root) {
  const norm = (x) => String(x == null ? '' : x).trim().toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

  // Número estrito: número finito ou texto numérico completo (vírgula ou
  // ponto decimal). Texto parcial («1abc»), vazio ou outra coisa -> null.
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    const s = v.trim();
    if (!/^-?\d+([.,]\d+)?$/.test(s)) return null;
    const n = Number(s.replace(',', '.'));
    return isFinite(n) ? n : null;
  }

  const fmtMin = (m) => m === 1440 ? '00:00' :
    String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

  // Último domingo do mês (regra UE da mudança de hora em Europe/Lisbon).
  function lastSunday(y, month) { // month 1-12
    const d = new Date(Date.UTC(y, month, 0)); // último dia do mês
    return d.getUTCDate() - d.getUTCDay();
  }

  // Etiquetas de fim de intervalo esperadas num dia local: 96 normais,
  // 92 na primavera (salta 01:15–02:00), 100 no outono (repete 01:15–02:00).
  function expectedLabels(y, m, d) {
    const labels = [];
    for (let min = 15; min <= 1440; min += 15) labels.push(min);
    if (m === 3 && d === lastSunday(y, 3)) return labels.filter(x => x < 75 || x > 120);
    if (m === 10 && d === lastSunday(y, 10)) {
      const out = [];
      for (const x of labels) { out.push(x); if (x === 120) out.push(75, 90, 105, 120); }
      return out;
    }
    return labels;
  }

  function parseEredes(rows) {
    if (!Array.isArray(rows)) throw new Error('Formato não reconhecido: ficheiro sem linhas.');
    const h = rows.findIndex(r => Array.isArray(r) &&
      r.some(x => norm(x) === 'data') && r.some(x => norm(x) === 'hora'));
    if (h < 0) throw new Error('Formato não reconhecido: não encontrei o cabeçalho «Data»/«Hora».');
    const head = rows[h].map(norm);
    const cols = (pred) => head.map((x, i) => pred(x) ? i : -1).filter(i => i >= 0);
    const one = (pred, nome) => {
      const found = cols(pred);
      if (!found.length) throw new Error(`Não encontrei a coluna obrigatória «${nome}» no cabeçalho.`);
      if (found.length > 1) throw new Error(`Cabeçalho ambíguo: coluna «${nome}» duplicada.`);
      return found[0];
    };
    const iD = one(x => x === 'data', 'Data');
    const iH = one(x => x === 'hora', 'Hora');
    const iC = one(x => x.startsWith('consumo medido'), 'Consumo medido');
    const iI = one(x => x.startsWith('injecao na rede medida'), 'Injeção na rede medida');

    // Estado localizado por cabeçalho «Estado» (nomeado ou por ordem das
    // colunas de estado); nunca pela posição assumida junto ao valor.
    const estados = cols(x => x.startsWith('estado'));
    if (!estados.length) {
      throw new Error('Não encontrei a coluna «Estado» (Real/Estimado) no cabeçalho; sem estado não assumo dados reais nem estimados.');
    }
    const named = (kw) => estados.filter(i => head[i].includes(kw));
    let iEC, iEI;
    if (named('consumo').length || named('injecao').length) {
      if (named('consumo').length !== 1 || named('injecao').length !== 1) {
        throw new Error('Cabeçalho ambíguo: colunas «Estado» nomeadas incompletas ou duplicadas.');
      }
      iEC = named('consumo')[0]; iEI = named('injecao')[0];
    } else if (estados.length === 1) {
      iEC = iEI = estados[0];
    } else if (estados.length === 2) {
      // cada valor usa a primeira coluna de estado depois dele; se isso
      // colidir, associa por ordem (1.º estado <-> 1.º valor no ficheiro)
      const after = (i) => estados.find(e => e > i);
      iEC = after(iC); iEI = after(iI);
      if (iEC === undefined || iEI === undefined || iEC === iEI) {
        const vals = [iC, iI].sort((a, b) => a - b);
        const byVal = {}; vals.forEach((v, k) => { byVal[v] = estados[k]; });
        iEC = byVal[iC]; iEI = byVal[iI];
      }
    } else {
      throw new Error('Cabeçalho ambíguo: demasiadas colunas «Estado».');
    }

    const cell = (r, i) => (r && i < r.length) ? r[i] : undefined;
    const filled = (v) => v !== undefined && v !== null && String(v).trim() !== '';
    const days = new Map(); // date -> {labels: Map(min -> [reads]), problems: []}
    const dayOf = (date) => {
      if (!days.has(date)) days.set(date, { date, labels: new Map(), problems: [] });
      return days.get(date);
    };

    for (let k = h + 1; k < rows.length; k++) {
      const r = rows[k];
      if (!Array.isArray(r)) continue;
      const rawD = cell(r, iD), rawH = cell(r, iH);
      if (!filled(rawD) || !filled(rawH)) {
        // linha vazia ou rodapé sem leituras: ignorar; com leituras mas sem
        // data/hora é linha incompleta, não é saltada em silêncio
        if ([iC, iI, iEC, iEI].some(i => filled(cell(r, i)))) {
          throw new Error(`Linha ${k + 1} incompleta: tem leituras mas falta Data/Hora.`);
        }
        continue;
      }
      const dm = /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(String(rawD).trim());
      const hm = /^(\d{2}):(\d{2})$/.exec(String(rawH).trim());
      const y = dm && +dm[1], m = dm && +dm[2], d = dm && +dm[3];
      const hh = hm && +hm[1], mm = hm && +hm[2];
      const chk = dm && new Date(Date.UTC(y, m - 1, d));
      if (!dm || !hm || chk.getUTCFullYear() !== y || chk.getUTCMonth() !== m - 1 ||
          chk.getUTCDate() !== d || hh > 23 || mm > 59 || mm % 15 !== 0) {
        throw new Error(`Data/hora inválida no ficheiro: ${rawD} ${rawH} (linha ${k + 1}).`);
      }
      // a hora no ficheiro é o FIM do intervalo (00:15 = 00:00–00:15); 00:00 pertence ao dia anterior
      const endMin = hh * 60 + mm;
      const start = Date.UTC(y, m - 1, d, hh, mm) - 15 * 60000;
      const date = new Date(start).toISOString().slice(0, 10);
      const label = endMin === 0 ? 1440 : endMin;
      const day = dayOf(date);
      const c = num(cell(r, iC)), i = num(cell(r, iI));
      const estC = norm(cell(r, iEC)), estI = norm(cell(r, iEI));
      const estadoOk = (e) => e === 'real' || e.startsWith('estimad');
      if (c === null || i === null || c < 0 || i < 0 || c >= 100 || i >= 100) {
        day.problems.push(`valor inválido às ${fmtMin(label)} (consumo «${cell(r, iC)}», injeção «${cell(r, iI)}»)`);
        continue;
      }
      if (!estadoOk(estC) || !estadoOk(estI)) {
        day.problems.push(`estado inválido/ausente às ${fmtMin(label)} («${cell(r, iEC)}»/«${cell(r, iEI)}»)`);
        continue;
      }
      const read = { c, i, real: estC === 'real' && estI === 'real' };
      if (!day.labels.has(label)) day.labels.set(label, []);
      day.labels.get(label).push(read);
    }
    if (!days.size) throw new Error('O ficheiro não tem leituras.');

    const out = [], rejected = [];
    for (const day of [...days.values()].sort((a, b) => a.date.localeCompare(b.date))) {
      const [y, m, d] = day.date.split('-').map(Number);
      const expected = expectedLabels(y, m, d);
      const queues = new Map([...day.labels].map(([label, list]) => [label, [...list]]));
      const missing = [], c = [], i = [];
      let real = true;
      for (const label of expected) {
        const q = queues.get(label);
        if (!q || !q.length) { missing.push(fmtMin(label)); continue; }
        const read = q.shift();
        c.push(read.c); i.push(read.i);
        if (!read.real) real = false;
      }
      const extra = [];
      for (const [label, q] of queues) for (let n = 0; n < q.length; n++) extra.push(fmtMin(label));
      const problems = [...day.problems];
      if (missing.length) problems.push(`lacunas: faltam ${missing.length} intervalos (${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ', …' : ''})`);
      if (extra.length) problems.push(`duplicados: ${extra.length} intervalos a mais (${extra.slice(0, 8).join(', ')}${extra.length > 8 ? ', …' : ''})`);
      if (problems.length) rejected.push({ date: day.date, reason: problems.join('; ') });
      else out.push({ date: day.date, c, i, s: real ? 'R' : 'E' });
    }
    out.rejected = rejected;
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { parseEredes };
  else root.parseEredes = parseEredes;
})(typeof window !== 'undefined' ? window : globalThis);
