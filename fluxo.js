// Lógica do fluxo de energia (produção, casa, rede). Funciona no browser (window.EnergyFlow) e em Node.
(function (root) {
  const EPS = 0.03;                                   // abaixo disto é ruído do inversor (ex.: −0,03 kW de noite)
  const clean = v => (v == null || !isFinite(v)) ? null : (Math.abs(v) < EPS ? 0 : v);
  const k = v => v.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kW';

  // r: { gen, load, grid, feedin } em kW (null = a Fox não devolveu a variável)
  // Regras: sol → casa = produção que não foi injetada (limitada ao consumo);
  //         sol → rede = injeção; rede → casa = compra à rede.
  function compute(r, opts) {
    opts = opts || {};
    let P = Math.max(0, clean(r.gen) ?? 0);
    let L = clean(r.load), G = clean(r.grid), F = clean(r.feedin);
    if (L != null) L = Math.max(0, L);
    if (G != null) G = Math.max(0, G);
    if (F != null) F = Math.max(0, F);
    const given = L != null || G != null || F != null;
    // Sem medidor a Fox devolve zeros: com produção e tudo o resto a zero, o balanço não fecha.
    const allZero = (L || 0) <= EPS && (G || 0) <= EPS && (F || 0) <= EPS;
    let noMeter = false;
    if (given && P >= 0.3 && allZero) noMeter = true;
    if (given && L != null && G != null && F != null && Math.abs(P + G - L - F) > Math.max(0.3, 0.25 * P)) noMeter = true;
    if (given && allZero && opts.knownNoMeter) noMeter = true;   // de noite não se distingue: usa o que já se aprendeu de dia
    const meterOk = given && !noMeter && ((L || 0) > EPS || (G || 0) > EPS || (F || 0) > EPS);
    if (noMeter) { L = null; G = null; F = null; }
    const meter = given && !noMeter;
    // completa o que falta com o balanço: produção + compra = consumo + injeção
    if (L == null && G != null && F != null) L = Math.max(0, P + G - F);
    if (G == null && L != null && F != null) G = Math.max(0, L - (P - F));
    if (F == null && L != null && G != null) F = Math.max(0, P + G - L);
    if (F == null && L != null && G == null) { F = Math.max(0, P - L); G = Math.max(0, L - P); }
    const sc = F != null ? Math.max(0, P - F) : (L != null ? Math.min(L, P) : null);
    const f = { P, L, G, F, meter, noMeter, meterOk, producing: P >= 0.05,
                sc: sc == null ? null : (L != null ? Math.min(L, sc) : sc), sr: F, rc: G };
    f.mode = (f.sr || 0) > EPS ? 'inject' : (f.rc || 0) > EPS ? 'buy' : 'idle';
    f.text = describe(f);
    return f;
  }

  function describe(f) {
    if (!f.meter) return f.producing ? `A produzir ${k(f.P)}. A Fox não mede consumo nem rede (sem medidor).` : 'Sem produção neste momento. A Fox não mede consumo nem rede (sem medidor).';
    const parts = [];
    if (f.producing) {
      let s = `A produzir ${k(f.P)}`;
      const to = [];
      if ((f.sc || 0) > EPS) to.push(`${k(f.sc)} vão para a casa`);
      if ((f.sr || 0) > EPS) to.push(`${k(f.sr)} são injetados na rede`);
      parts.push(s + (to.length ? ': ' + to.join(' e ') : ''));
    } else parts.push('Sem produção (noite ou céu muito escuro)');
    if ((f.rc || 0) > EPS) parts.push(`a casa compra ${k(f.rc)} à rede`);
    else if (!f.producing && (f.L || 0) > EPS) parts.push(`a casa consome ${k(f.L)}`);
    return parts.join('; ') + '.';
  }

  const api = { compute };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.EnergyFlow = api;
})(typeof window !== 'undefined' ? window : globalThis);
