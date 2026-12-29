// Leitura do Excel «Dados de Energia» do Balcão Digital da E-Redes.
// Funciona no browser (window.parseEredes) e em Node (module.exports).
(function (root) {
  function num(v) {
    if (typeof v === 'number') return v;
    const n = parseFloat(String(v).replace(',', '.'));
    return isNaN(n) ? 0 : n;
  }

  // rows: matriz de linhas (SheetJS sheet_to_json com header:1)
  // devolve dias com 1 valor (kW) por intervalo de 15 min: [{date, c:[...], i:[...], s:'R'|'E'}]
  // Aceita os dois formatos da E-Redes (mensal e por intervalo de datas, que traz uma coluna «Contador»):
  // as colunas são localizadas pelo nome do cabeçalho, não pela posição.
  function parseEredes(rows) {
    const h = rows.findIndex(r => r && r.includes('Data') && r.includes('Hora'));
    if (h < 0) throw new Error('Formato não reconhecido: não encontrei o cabeçalho «Data»/«Hora».');
    const head = rows[h].map(x => String(x).trim());
    const col = (pred) => head.findIndex(pred);
    const iD = col(x => x === 'Data'), iH = col(x => x === 'Hora');
    const iC = col(x => x.startsWith('Consumo medido'));
    const iI = col(x => x.startsWith('Injeção na rede medida'));
    if (iC < 0 || iI < 0) throw new Error('Não encontrei as colunas «Consumo medido» e «Injeção na rede medida».');
    const reads = [];
    for (let k = h + 1; k < rows.length; k++) {
      const r = rows[k];
      if (!r || !r[iD] || !r[iH]) continue;
      const [y, m, d] = String(r[iD]).split('/').map(Number);
      const [hh, mm] = String(r[iH]).split(':').map(Number);
      const chk = new Date(Date.UTC(y, m - 1, d));
      if (![y, m, d, hh, mm].every(Number.isInteger) || chk.getUTCFullYear() !== y ||
          chk.getUTCMonth() !== m - 1 || chk.getUTCDate() !== d || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
        throw new Error(`Data/hora inválida no ficheiro: ${r[iD]} ${r[iH]}.`);
      }
      // a hora no ficheiro é o FIM do intervalo (00:15 = 00:00–00:15); 00:00 pertence ao dia anterior
      const start = Date.UTC(y, m - 1, d, hh, mm) - 15 * 60000;
      const real = String(r[iC + 1]).trim() === 'Real' && String(r[iI + 1]).trim() === 'Real';
      reads.push({ start, c: num(r[iC]), i: num(r[iI]), real });
    }
    if (!reads.length) throw new Error('O ficheiro não tem leituras.');
    reads.sort((a, b) => a.start - b.start);
    const days = {};
    for (const x of reads) {
      const key = new Date(x.start).toISOString().slice(0, 10);
      const d = (days[key] = days[key] || { date: key, c: [], i: [], s: 'R' });
      d.c.push(x.c); d.i.push(x.i);
      if (!x.real) d.s = 'E';
    }
    return Object.values(days).sort((a, b) => a.date.localeCompare(b.date));
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { parseEredes };
  else root.parseEredes = parseEredes;
})(typeof window !== 'undefined' ? window : globalThis);
