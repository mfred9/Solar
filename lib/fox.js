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

// devolve { ok:true, result } ou { ok:false, error, errno }
async function foxCall(method, path, body, query) {
  const { FOX_API_KEY, FOX_SN } = process.env;
  const miss = [!FOX_API_KEY && 'FOX_API_KEY', !FOX_SN && 'FOX_SN'].filter(Boolean);
  if (miss.length) return { ok: false, error: 'Falta na Vercel: ' + miss.join(', ') };
  try {
    const url = HOST + path + (query ? '?' + new URLSearchParams(query) : '');
    const r = await fetch(url, {
      method,
      headers: authHeaders(path, FOX_API_KEY),
      body: body ? JSON.stringify({ sn: FOX_SN, ...body }) : undefined,
    });
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch { return { ok: false, error: `Resposta inesperada da Fox (HTTP ${r.status}): ${text.slice(0, 120)}` }; }
    if (j.errno !== 0) return { ok: false, errno: j.errno, error: `Fox errno ${j.errno}: ${j.msg || 'sem mensagem'}` };
    return { ok: true, result: j.result };
  } catch (e) {
    return { ok: false, error: 'Falha a contactar a Fox: ' + e.message };
  }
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
