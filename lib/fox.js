// Chamadas à FoxESS Cloud. Usado por api/fox.js, api/solar.js e api/status.js.
const crypto = require('crypto');

const HOST = 'https://www.foxesscloud.com';

function authHeaders(path, token) {
  const timestamp = String(Date.now());
  // a Fox exige as sequências literais \r\n (barra+r+barra+n) na assinatura (só o caminho, sem query)
  const signature = crypto
    .createHash('md5')
    .update(`${path}\\r\\n${token}\\r\\n${timestamp}`)
    .digest('hex');
  return { token, timestamp, signature, lang: 'en', 'Content-Type': 'application/json' };
}

// N154: timeout por tentativa (FOX_TIMEOUT_MS, omissão 8000) e retry
// limitado (FOX_RETRIES, omissão 1) só em timeout/rede/HTTP 5xx.
// Todas as chamadas Fox são leituras (report/history/generation),
// por isso repetir nunca duplica escrita. errno/malformado/4xx não
// repetem. Valores finais são decisão do Fred (§18), configuráveis.
const { envInt } = require('./perf');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// devolve { ok:true, result } ou { ok:false, error, errno, timeout? }
async function foxCall(method, path, body, query) {
  const { FOX_API_KEY, FOX_SN } = process.env;
  const miss = [!FOX_API_KEY && 'FOX_API_KEY', !FOX_SN && 'FOX_SN'].filter(Boolean);
  if (miss.length) return { ok: false, error: 'Falta na Vercel: ' + miss.join(', ') };
  const timeoutMs = envInt('FOX_TIMEOUT_MS', 8000, 100, 60000);
  const retries = envInt('FOX_RETRIES', 1, 0, 3);
  const url = HOST + path + (query ? '?' + new URLSearchParams(query) : '');
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await sleep(250 * attempt);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, {
        method,
        headers: authHeaders(path, FOX_API_KEY),
        body: body ? JSON.stringify({ sn: FOX_SN, ...body }) : undefined,
        signal: ctrl.signal,
      });
      const text = await r.text();
      let j;
      try { j = JSON.parse(text); } catch {
        last = { ok: false, error: `Resposta inesperada da Fox (HTTP ${r.status}): ${text.slice(0, 120)}` };
        if (r.status >= 500 && attempt < retries) continue;
        return last;
      }
      // HTTP 5xx/429 repete mesmo com corpo JSON/errno: é falha
      // transitória do servidor, não erro de pedido. errno em
      // HTTP 200 continua sem repetir.
      if (r.status >= 500 || r.status === 429) {
        last = { ok: false, errno: j.errno, error: `Fox HTTP ${r.status}: ${j.msg || 'sem mensagem'}` };
        if (attempt < retries) continue;
        return last;
      }
      if (j.errno !== 0) return { ok: false, errno: j.errno, error: `Fox errno ${j.errno}: ${j.msg || 'sem mensagem'}` };
      return { ok: true, result: j.result };
    } catch (e) {
      const timeout = e && (e.name === 'AbortError' || ctrl.signal.aborted);
      last = { ok: false, timeout: !!timeout, error: timeout ? `Fox sem resposta em ${timeoutMs} ms.` : 'Falha a contactar a Fox: ' + e.message };
      if (attempt >= retries) return last;
    } finally { clearTimeout(timer); }
  }
  return last;
}

// Relatório de energia (kWh). Sem month -> 12 valores (ano); com month -> um valor por dia; com day -> 24 valores (hora).
async function foxReport(year, month, day) {
  const dimension = day ? 'day' : month ? 'month' : 'year';
  const body = { year, dimension, variables: ['generation', 'feedin', 'gridConsumption'] };
  if (month) body.month = month;
  if (day) body.day = day;
  const r = await foxCall('POST', '/op/v0/device/report/query', body);
  if (!r.ok) return r;
  const data = {};
  for (const v of r.result || []) data[v.variable] = v.values;
  return { ok: true, data };
}

// Histórico de potência (kW) entre dois instantes (ms), no máximo 24 h por pedido.
// devolve { ok:true, series:{ variavel: [{t:'AAAA-MM-DD HH:MM', v}] } }
async function foxHistory(begin, end, variables) {
  const r = await foxCall('POST', '/op/v0/device/history/query', { variables, begin, end });
  if (!r.ok) return r;
  const series = {};
  for (const dev of r.result || []) {
    for (const d of dev.datas || []) {
      series[d.variable] = (d.data || []).map(p => ({ t: String(p.time).slice(0, 16), v: Number(p.value) }));
    }
  }
  return { ok: true, series };
}

// Totais acumulados (hoje, mês, desde sempre). Pode não existir em todos os inversores.
async function foxGeneration() {
  const { FOX_SN } = process.env;
  return foxCall('GET', '/op/v0/device/generation', null, { sn: FOX_SN || '' });
}

module.exports = { foxCall, foxReport, foxHistory, foxGeneration };
