// N154/A9: consultas limitadas com histórico crescente.
// Período por score do índice (sem varrer/fetch fora do período),
// agregados mensais em streaming, top-K limitado e cache de estado
// com TTL e stale rotulado. Limites operacionais são configuráveis
// por ambiente; os valores por omissão são conservadores e a decisão
// final de TTL/limites/custo continua do Fred (issue Solar#15 §18).
const { validDate, todayLisbon } = require('./dates');

const envInt = (name, def, min, max) => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v >= min && v <= max ? v : def;
};

// ?from=AAAA-MM-DD&to=AAAA-MM-DD (ambos opcionais, inclusivos).
// Devolve {from,to} ou {error} acionável; nunca ignora período inválido.
function parsePeriod(query = {}) {
  const from = query.from ? String(query.from) : null;
  const to = query.to ? String(query.to) : null;
  if (from && !validDate(from)) return { error: `Data inválida em «from»: ${from}.` };
  if (to && !validDate(to)) return { error: `Data inválida em «to»: ${to}.` };
  if (from && to && from > to) return { error: `Período invertido: «from» ${from} é posterior a «to» ${to}.` };
  return { from, to };
}
const score = d => Number(d.replace(/-/g, ''));

const bounds = period => [period.from ? score(period.from) : '-inf', period.to ? score(period.to) : '+inf'];

// Datas do índice dentro do período, zrange por score: o Redis devolve
// só os membros do período (sem full scan do índice).
async function periodDates(r, period) {
  const [min, max] = bounds(period);
  return r.zrange('eredes:days', min, max, { byScore: true });
}
// N154-1: página cortada no índice (LIMIT offset/count no zrange),
// antes de buscar registos — nunca buscar todas as datas do período
// para depois cortar. O slice final é só defesa para stores que
// ignorem o LIMIT; o fetch fica limitado à página na mesma.
async function periodPage(r, period, offset, limit) {
  const [min, max] = bounds(period);
  const dates = await r.zrange('eredes:days', min, max,
    { byScore: true, limit: { offset, count: limit } });
  return dates.length > limit ? dates.slice(offset, offset + limit) : dates;
}
// Total do período sem buscar datas: zcount por score.
async function periodCount(r, period) {
  const [min, max] = bounds(period);
  if (typeof r.zcount === 'function') return r.zcount('eredes:days', min, max);
  return (await periodDates(r, period)).length;
}
// Período por omissão (N154-1): últimos N dias até hoje (Europe/Lisbon).
// Sem parâmetros nunca é full scan; histórico completo só com
// período explícito ou paginação explícita.
function defaultPeriod(daysBack) {
  const to = todayLisbon();
  const from = new Date(Date.parse(to + 'T00:00:00Z') - (daysBack - 1) * 86400000)
    .toISOString().slice(0, 10);
  return { from, to };
}

const OK_LENGTHS = [92, 96, 100];
const validRow = row => row && Array.isArray(row.c) && Array.isArray(row.i) &&
  row.c.length === row.i.length && OK_LENGTHS.includes(row.c.length) &&
  row.c.every(v => typeof v === 'number' && isFinite(v) && v >= 0 && v < 100) &&
  row.i.every(v => typeof v === 'number' && isFinite(v) && v >= 0 && v < 100);

// Lê dias em blocos de 100 (comandos Redis contados = orçamento medido),
// chamando fn(date,row|null) por dia do índice. Linha em falta/inválida
// é contada como missing, nunca convertida em zero silencioso.
async function scanDays(r, dates, fn) {
  let commands = 0, missing = 0;
  for (let k = 0; k < dates.length; k += 100) {
    const chunk = dates.slice(k, k + 100);
    const rows = await r.mget(...chunk.map(d => 'eredes:day:' + d));
    commands++;
    rows.forEach((row, n) => {
      if (!validRow(row)) { missing++; fn(chunk[n], null); return; }
      fn(chunk[n], row);
    });
  }
  return { commands, missing };
}

const daySummary = (date, row) => {
  const h = Array(24).fill(0), j = Array(24).fill(0);
  const len = row.c.length;
  row.c.forEach((v, idx) => {
    const hh = Math.min(23, Math.floor(idx * 24 / len));
    h[hh] += v / 4; j[hh] += row.i[idx] / 4;
  });
  return {
    d: date, s: row.s,
    c: row.c.reduce((a, b) => a + b, 0) / 4,
    i: row.i.reduce((a, b) => a + b, 0) / 4,
    p: Math.max(...row.c), h, j,
  };
};

// Agregado mensal em streaming: memória O(meses), resposta limitada.
function monthlyAggregate() {
  const months = new Map();
  return {
    add(date, row) {
      const key = date.slice(0, 7);
      const m = months.get(key) || { month: key, days: 0, missing: 0, c: 0, i: 0, p: 0 };
      if (!row) m.missing++;
      else {
        m.days++;
        m.c += row.c.reduce((a, b) => a + b, 0) / 4;
        m.i += row.i.reduce((a, b) => a + b, 0) / 4;
        m.p = Math.max(m.p, ...row.c);
      }
      months.set(key, m);
    },
    list() {
      return [...months.values()].sort((a, b) => a.month < b.month ? -1 : 1)
        .map(m => ({ ...m, c: +m.c.toFixed(3), i: +m.i.toFixed(3), complete: m.missing === 0 }));
    },
  };
}

// Top-K limitado: guarda no máximo K candidatos, empate estável
// (primeiro cronológico fica). Sem guardar todos os picos.
function topK(k) {
  const items = [];
  return {
    get size() { return items.length; },
    add(item) {
      if (items.length < k) { items.push(item); return; }
      let min = 0;
      for (let n = 1; n < items.length; n++) if (items[n].kw < items[min].kw) min = n;
      if (item.kw > items[min].kw) items[min] = item;
    },
    list() {
      return items.slice().sort((a, b) => b.kw - a.kw ||
        (a.date < b.date ? -1 : a.date > b.date ? 1 : a.time < b.time ? -1 : 1));
    },
  };
}

// Cache de estado com TTL + stale rotulado + single-flight:
// pedidos concorrentes partilham o mesmo refresh; se o refresh
// falhar e houver valor anterior, devolve-o marcado stale com idade.
function statusCache(ttlMs) {
  let cached = null, inflight = null;
  return {
    // N154-2: version é a versão dos dados (status:version no Redis,
    // incrementada em cada mutação auditada). Versão diferente da
    // cacheada invalida mesmo dentro do TTL, entre instâncias.
    async get(refresh, now = Date.now(), version = null) {
      if (cached && version !== null && cached.version !== version) cached = null;
      if (cached && now - cached.at < ttlMs) return { value: cached.value, cached: true, stale: false, ageMs: now - cached.at };
      if (!inflight) {
        inflight = (async () => {
          try {
            const value = await refresh();
            cached = { value, at: now, version };
            return { value, cached: false, stale: false, ageMs: 0 };
          } catch (e) {
            if (cached) return { value: cached.value, cached: true, stale: true, ageMs: now - cached.at };
            throw e;
          } finally { inflight = null; }
        })();
      }
      return inflight;
    },
    _reset() { cached = null; inflight = null; },
  };
}

module.exports = { envInt, parsePeriod, periodDates, periodPage, periodCount, defaultPeriod, scanDays, daySummary, monthlyAggregate, topK, statusCache, validRow };
