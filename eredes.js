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
  function parseEredes(rows) {
    const h = rows.findIndex(r => r && r[0] === 'Data');
    if (h < 0) throw new Error('Formato não reconhecido: não encontrei o cabeçalho «Data».');
    const reads = [];
    for (let k = h + 1; k < rows.length; k++) {
      const r = rows[k];
      if (!r || !r[0] || !r[1]) continue;
      const [y, m, d] = String(r[0]).split('/').map(Number);
      const [hh, mm] = String(r[1]).split(':').map(Number);
      // a hora no ficheiro é o FIM do intervalo (00:15 = 00:00–00:15); 00:00 pertence ao dia anterior
      const start = Date.UTC(y, m - 1, d, hh, mm) - 15 * 60000;
      const real = String(r[3]).trim() === 'Real' && String(r[5]).trim() === 'Real';
      reads.push({ start, c: num(r[2]), i: num(r[4]), real });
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
