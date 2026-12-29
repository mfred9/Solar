// Faturas da luz: leitura do PDF (formato EDP Comercial) e divisão por mês.
// Funciona no browser (window.Fatura) e em Node (module.exports).
(function (root) {
  const MES = { janeiro: 1, fevereiro: 2, 'março': 3, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7,
                agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
  const pt = s => parseFloat(String(s).replace(/\./g, '').replace(',', '.'));
  const sum = a => a.reduce((x, y) => x + y, 0);
  const r2 = n => Math.round(n * 100) / 100;
  const money = n => n.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const kw = n => n.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kWh';
  const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const realDate = v => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); if (!m) return false;
    const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3]; };

  // extrai o texto de um PDF com pdf.js (lib = pdfjsLib)
  async function pdfToText(lib, data) {
    const pdf = await lib.getDocument({ data, isEvalSupported: false }).promise;
    let out = '';
    for (let p = 1; p <= pdf.numPages; p++) {
      const items = (await (await pdf.getPage(p)).getTextContent()).items;
      let lastY = null;
      for (const it of items) {
        const y = it.transform[5];
        if (lastY !== null && Math.abs(y - lastY) > 2) out += '\n';
        else if (out && !out.endsWith('\n')) out += ' ';
        out += it.str;
        lastY = y;
      }
      out += '\n';
    }
    return out;
  }

  // Lê uma fatura EDP. Devolve { ini, fim, nf, kwh, en, pot, tax, iva, total, avisos[] }.
  // Os valores são só uma sugestão: o utilizador confirma/corrige antes de gravar.
  function parseFatura(text) {
    const t = text.replace(/\u00a0/g, ' ');
    const f = { ini: '', fim: '', nf: '', kwh: null, en: null, pot: null, tax: null, iva: null, total: null, avisos: [],
      componentes: { kwh: 'ausente', en: 'ausente', pot: 'ausente', tax: 'ausente', iva: 'ausente', total: 'ausente' } };

    const mp = t.match(/Per[ií]odo de fatura[çc][aã]o:\s*(\d{1,2})\s+de\s+([a-zçã]+)(?:\s+(?:de\s+)?(\d{4}))?\s+a\s+(\d{1,2})\s+de\s+([a-zçã]+)\s+(?:de\s+)?(\d{4})/i);
    if (mp) {
      const m1 = MES[mp[2].toLowerCase()], m2 = MES[mp[5].toLowerCase()], y2 = +mp[6];
      const y1 = mp[3] ? +mp[3] : (m1 > m2 ? y2 - 1 : y2);
      if (m1 && m2) {
        const ini = iso(y1, m1, +mp[1]), fim = iso(y2, m2, +mp[4]);
        if (realDate(ini) && realDate(fim) && ini <= fim) { f.ini = ini; f.fim = fim; }
        else f.avisos.push(`Período inválido na fatura: ${ini} a ${fim}. Corrija à mão.`);
      }
    }
    const nf = t.match(/Fatura n[ºo°]\s*([A-Z0-9]+\s+[A-Z0-9]+\/\d+)/);
    if (nf) f.nf = nf[1];

    // energia: linhas «N kWh preço € valor €» com preço >= 0,01 (exclui o IEC, 0,001 €/kWh)
    let kwh = 0, en = 0, nEn = 0, m;
    const reEn = /(-?[\d.]*\d(?:,\d+)?)\s*kWh\s+(\d[\d.]*,\d{3,4})\s*€\s+(-?\d[\d.]*,\d{2})\s*€/g;
    while ((m = reEn.exec(t))) {
      if (pt(m[2]) >= 0.01) { kwh += pt(m[1]); en += pt(m[3]); nEn++; }
    }
    if (nEn) { f.kwh = r2(kwh); f.en = r2(en); f.componentes.kwh = 'encontrado'; f.componentes.en = 'encontrado'; }

    // eletricidade sem IVA = «A Total X € sem IVA»; a potência é o que sobra depois da energia.
    // Assim os descontos e regularizações (linhas negativas) ficam já incluídos.
    const ats = [...t.matchAll(/\bA\s+Total\s+(-?\d[\d.]*,\d{2})\s*€\s+sem IVA/g)];
    if (ats.length > 1 && new Set(ats.map(x => x[1])).size > 1) {
      f.componentes.pot = 'ambíguo';
      f.avisos.push('Potência ambígua: vários «A Total … sem IVA» diferentes. Preencha à mão.');
    } else if (ats.length && f.en != null) {
      f.pot = r2(pt(ats[0][1]) - f.en);
      f.componentes.pot = 'derivado';
      f.avisos.push('Potência derivada de «A Total sem IVA» menos energia (inclui descontos/regularizações): confirme.');
    } else {
      let pot = 0, nPot = 0;
      const rePot = /(\d+)\s*dias\s+(\d[\d.]*,\d{3,4})\s*€\s+(-?\d[\d.]*,\d{2})\s*€/g;
      while ((m = rePot.exec(t))) { pot += pt(m[3]); nPot++; }
      if (nPot) { f.pot = r2(pot); f.componentes.pot = 'encontrado'; f.avisos.push('Potência somada linha a linha (não encontrei «A Total … sem IVA»): confirme.'); }
    }

    // taxas e contribuições (sem IVA)
    const grab = re => { const x = t.match(re); return x ? pt(x[1]) : null; };
    const taxParts = {
      DGEG: grab(/DGEG\s+\d+\s*mes(?:es)?\s+-?\d[\d.]*,\d+\s*€\s+(-?\d[\d.]*,\d{2})\s*€/),
      IEC: grab(/IEC\s+[\d.,]+\s*kWh\s+-?\d[\d.]*,\d+\s*€\s+(-?\d[\d.]*,\d{2})\s*€/),
      CAV: grab(/Contribui[çc][aã]o Audiovisual\s+\d+\s*mes(?:es)?\s+-?\d[\d.]*,\d+\s*€\s+(-?\d[\d.]*,\d{2})\s*€/),
    };
    const taxMissing = Object.keys(taxParts).filter(k => taxParts[k] == null);
    if (!taxMissing.length) { f.tax = r2(sum(Object.values(taxParts))); f.componentes.tax = 'encontrado'; }
    else f.avisos.push('Taxas/contribuições não lidas: ' + taxMissing.join(', ') + '. Ausência não é zero; preencha à mão.');

    const tots = [...t.matchAll(/Quanto tenho\s+a pagar\?\s*(-?\d[\d.]*,\d{2})\s*€/g)];
    if (tots.length > 1 && new Set(tots.map(x => x[1])).size > 1) {
      f.componentes.total = 'ambíguo';
      f.avisos.push('Total ambíguo: vários «Quanto tenho a pagar?» diferentes. Preencha à mão.');
    } else if (tots.length) { f.total = pt(tots[0][1]); f.componentes.total = 'encontrado'; }
    if (f.total != null && f.en != null && f.pot != null && f.tax != null) {
      f.iva = r2(f.total - f.en - f.pot - f.tax);
      f.componentes.iva = 'derivado';
      f.avisos.push('IVA derivado do total menos parcelas sem IVA (não lido diretamente): confirme.');
    }

    const falta = [['período', f.ini && f.fim], ['kWh/energia', f.en != null], ['potência', f.pot != null], ['taxas', f.tax != null], ['IVA', f.iva != null], ['total', f.total != null]]
      .filter(x => !x[1]).map(x => x[0]);
    if (falta.length) f.avisos.push('Não consegui ler: ' + falta.join(', ') + '. Preencha à mão.');
    return f;
  }

  // Lê uma fatura de autofaturação da venda do excedente (EZU Energia).
  // Devolve { nf, data, lines:[{ini,fim,kwh,p,v}], total, kwh, avisos[] }; o total é a soma das linhas.
  function parseExcedente(text) {
    const t = text.replace(/\u00a0/g, ' ');
    const x = { nf: '', data: '', lines: [], total: null, kwh: null, avisos: [] };
    const h = t.match(/Fatura\s+FT\s+([A-Z.]+\d+\/\d+)\s+de\s+(\d{2})\/(\d{2})\/(\d{4})/);
    if (h) { x.nf = 'FT ' + h[1]; const dt = `${h[4]}-${h[3]}-${h[2]}`;
      if (realDate(dt)) x.data = dt; else x.avisos.push(`Data inválida na fatura: ${dt}. Corrija à mão.`); }
    // o pdf.js pode trocar a ordem das colunas de uma linha: lê cada linha «Excedente…» por tipo de valor.
    // Os preços vêm com 2 a 6 casas («0,03 €», «0,030000 €»): dos montantes em € da linha,
    // o preço unitário é o menor e o valor da linha é o maior (confirmado por kWh × preço).
    for (const line of t.split('\n').filter(l => /Excedente/.test(l))) {
      const dates = line.match(/\d{4}-\d{2}-\d{2}/g) || [];
      const amounts = [...line.matchAll(/(-?\d[\d.]*,\d{2,6})\s*€/g)].map(m => pt(m[1]));
      const q = line.match(/(\d[\d.]*,\d{2})(?!\d)(?!\s*[€%])/);
      if (dates.length >= 2 && !(realDate(dates[0]) && realDate(dates[1]))) {
        x.avisos.push(`Linha com datas inválidas: ${dates[0]} a ${dates[1]} (ignorada).`);
      } else if (dates.length >= 2 && dates[1] < dates[0]) {
        // Período invertido (N165): nunca ordenar silenciosamente.
        x.avisos.push(`Linha com período invertido: ${dates[0]} a ${dates[1]} (ignorada).`);
      } else if (dates.length > 2 || amounts.length > 2) {
        x.avisos.push(`Linha de excedente ambígua (${dates.length} datas, ${amounts.length} montantes): ignorada, confirme à mão.`);
      } else if (dates.length >= 2 && amounts.length >= 2 && q) {
        const d = dates.slice(0, 2), kwh = pt(q[1]);
        const price = Math.min(...amounts), value = Math.max(...amounts);
        x.lines.push({ ini: d[0], fim: d[1], kwh, p: price, v: value });
        if (Math.abs(kwh * price - value) > Math.max(0.02, kwh * 0.0051)) x.avisos.push(`Linha ${d[0]} a ${d[1]}: kWh × preço (${money(kwh * price)}) não bate com o valor (${money(value)}).`);
      } else {
        x.avisos.push('Linha de excedente incompleta (datas, kWh, preço ou valor em falta): ignorada, confirme à mão.');
      }
    }
    if (x.lines.length) {
      x.total = r2(sum(x.lines.map(l => l.v)));
      x.kwh = r2(sum(x.lines.map(l => l.kwh)));
    }
    if (!x.nf || !x.data) x.avisos.push('Não consegui ler o número ou a data da fatura.');
    if (!x.lines.length) x.avisos.push('Não encontrei linhas de excedente.');
    const tp = t.match(/Total Produzido:\s*(\d[\d.]*,\d{2})\s*kWh/);
    if (tp && x.kwh != null && Math.abs(pt(tp[1]) - x.kwh) > 0.05) x.avisos.push(`A soma das linhas (${kw(x.kwh)}) não bate com «Total Produzido» (${kw(pt(tp[1]))}).`);
    const tt = t.match(/Total\s*\(€\)\s*(\d[\d.]*,\d{2})/) || t.match(/(\d[\d.]*,\d{2})\s+\1\s+Mercadoria/);
    if (tt && x.total != null && Math.abs(pt(tt[1]) - x.total) > 0.05) x.avisos.push(`A soma das linhas (${money(x.total)}) não bate com o total da fatura (${money(pt(tt[1]))}).`);
    return x;
  }

  function daysBetween(ini, fim) {
    const out = [];
    if (!realDate(ini) || !realDate(fim) || fim < ini) return out;
    for (let t = Date.parse(ini + 'T00:00:00Z'), e = Date.parse(fim + 'T00:00:00Z'); t <= e; t += 86400000) {
      out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
  }

  // Divide cada fatura pelos meses.
  // method 'consumo': a energia reparte-se pelos dias segundo o consumo da rede (E-Redes) desse dia.
  //   Se faltarem dias, os que faltam usam a média dos dias com dados (modo «parcial», só se houver >= 50%).
  //   Sem dados suficientes, cai para 'meio'.
  // method 'meio': tudo repartido por igual por dia.
  // Potência e taxas: por igual por dia. IVA: proporcional ao valor sem IVA de cada dia.
  // consByDay: Map 'AAAA-MM-DD' -> kWh comprados à rede nesse dia.
  // Devolve todos os meses tocados, com `full` = true só se os dias do mês estão todos cobertos por faturas.
  const RANK = { consumo: 0, parcial: 1, meio: 2 };
  function splitMonthly(faturas, consByDay, method) {
    const months = {};
    for (const f of faturas) {
      const list = daysBetween(f.ini, f.fim), n = list.length;
      const covered = list.filter(d => consByDay.has(d));
      let mode = 'meio', w = list.map(() => 1);
      if (method === 'consumo' && covered.length >= n / 2) {
        const mean = sum(covered.map(d => consByDay.get(d))) / covered.length;
        const cand = list.map(d => consByDay.has(d) ? consByDay.get(d) : mean);
        if (sum(cand) > 0) { w = cand; mode = covered.length === n ? 'consumo' : 'parcial'; }
      }
      const sw = sum(w), base = f.en + f.pot + f.tax;
      list.forEach((d, k) => {
        const e = f.en * w[k] / sw, p = f.pot / n, tx = f.tax / n, b = e + p + tx;
        const iva = base > 0 ? f.iva * b / base : 0;
        const key = d.slice(0, 7);
        const mo = (months[key] = months[key] || { month: key, dias: 0, kwh: 0, en: 0, pot: 0, tax: 0, iva: 0, mode: 'consumo' });
        mo.dias++; mo.kwh += f.kwh * w[k] / sw; mo.en += e; mo.pot += p; mo.tax += tx; mo.iva += iva;
        if (RANK[mode] > RANK[mo.mode]) mo.mode = mode;
      });
    }
    return Object.values(months).sort((a, b) => a.month.localeCompare(b.month)).map(x => {
      const [y, m] = x.month.split('-').map(Number);
      const nd = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return { ...x, nd, full: x.dias === nd, total: x.en + x.pot + x.tax + x.iva };
    });
  }

  const addDay = (d, n = 1) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  // Custo (com IEC e IVA) da energia vinda da rede para k kWh num período de `dias` dias.
  // IVA: 6% até 200 kWh por 30 dias (proporcional aos dias), 23% no excedente e no IEC.
  // Só entram as parcelas que dependem do consumo; potência, DGEG e CAV são iguais com ou sem painéis.
  function varCost(p, L, k) {
    const iec = 0.001 * k;
    return k * p + iec + 0.06 * Math.min(k, L) * p + 0.23 * (Math.max(0, k - L) * p + iec);
  }
  // quanto mais teria custado a fatura sem painéis, se os kWh autoconsumidos tivessem vindo da rede
  function simulateNoSolar(inv, autoKwh) {
    const dias = daysBetween(inv.ini, inv.fim).length;
    const p = inv.kwh > 0 ? inv.en / inv.kwh : 0, L = 200 * dias / 30;
    return varCost(p, L, inv.kwh + autoKwh) - varCost(p, L, inv.kwh);
  }

  // Poupança por fatura: autoByDay = Map data -> kWh autoconsumidos (produção − injeção);
  // gridByDay = Map data -> kWh comprados à rede (E-Redes), só para estimar o período ainda sem fatura.
  // Devolve { rows, byDay (€ poupados por dia, só períodos faturados), est (período sem fatura ou null) }
  function savings(faturas, autoByDay, gridByDay) {
    const rows = [], byDay = new Map();
    const alloc = (map, list, saving) => {
      const w = list.map(d => autoByDay.get(d) || 0), sw = sum(w);
      list.forEach((d, k) => map.set(d, (map.get(d) || 0) + (sw > 0 ? saving * w[k] / sw : saving / list.length)));
    };
    const fats = [...faturas].sort((a, b) => a.ini.localeCompare(b.ini));
    for (const f of fats) {
      const list = daysBetween(f.ini, f.fim);
      const auto = sum(list.map(d => autoByDay.get(d) || 0));
      const saving = simulateNoSolar(f, auto);
      rows.push({ ini: f.ini, fim: f.fim, kwh: f.kwh, auto, real: f.total, sem: f.total + saving, saving, dias: list.length,
                  missing: list.filter(d => !autoByDay.has(d)).length });
      alloc(byDay, list, saving);
    }
    let est = null;
    const last = fats[fats.length - 1];
    if (last && gridByDay && gridByDay.size) {
      const lastDay = [...gridByDay.keys()].sort().pop();
      if (lastDay > last.fim) {
        const ini = addDay(last.fim), list = daysBetween(ini, lastDay);
        const kwh = sum(list.map(d => gridByDay.get(d) || 0)), p = last.kwh > 0 ? last.en / last.kwh : 0;
        const auto = sum(list.map(d => autoByDay.get(d) || 0));
        const missing = list.filter(d => !autoByDay.has(d)).length;
        if (missing <= list.length / 2) {
          est = { ini, fim: lastDay, kwh, auto, saving: simulateNoSolar({ ini, fim: lastDay, kwh, en: kwh * p }, auto), dias: list.length, missing };
        }
      }
    }
    return { rows, byDay, est };
  }

  // Períodos sem fatura entre a primeira e a última fatura importadas.
  function gaps(faturas) {
    const f = [...faturas].sort((x, y) => x.ini.localeCompare(y.ini)), out = [];
    if (!f.length) return out;
    let cursor = addDay(f[0].fim, 1);
    for (let i = 1; i < f.length; i++) {
      if (f[i].ini > cursor) out.push({ ini: cursor, fim: addDay(f[i].ini, -1) });
      const nxt = addDay(f[i].fim, 1);
      if (nxt > cursor) cursor = nxt;
    }
    return out.map(g => ({ ...g, dias: daysBetween(g.ini, g.fim).length }));
  }

  const api = { pdfToText, parseFatura, parseExcedente, gaps, daysBetween, splitMonthly, simulateNoSolar, savings };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Fatura = api;
})(typeof window !== 'undefined' ? window : globalThis);
