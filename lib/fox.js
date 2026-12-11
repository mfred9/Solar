// Chamada à FoxESS Cloud (relatório mensal). Usada por api/fox.js e api/status.js.
const crypto = require('crypto');

const HOST = 'https://www.foxesscloud.com';
const PATH = '/op/v0/device/report/query';

function authHeaders(path, token) {
  const timestamp = String(Date.now());
  // a Fox exige as sequências literais \r\n (barra+r+barra+n) na assinatura
  const signature = crypto
    .createHash('md5')
    .update(`${path}\\r\\n${token}\\r\\n${timestamp}`)
    .digest('hex');
  return { token, timestamp, signature, lang: 'en', 'Content-Type': 'application/json' };
}

// devolve { ok:true, data:{generation:[...], feedin:[...], gridConsumption:[...]} }
// ou { ok:false, error:'texto', errno }
async function foxReport(year, month) {
  const { FOX_API_KEY, FOX_SN } = process.env;
  const miss = [!FOX_API_KEY && 'FOX_API_KEY', !FOX_SN && 'FOX_SN'].filter(Boolean);
  if (miss.length) return { ok: false, error: 'Falta na Vercel: ' + miss.join(', ') };
  try {
    const r = await fetch(HOST + PATH, {
      method: 'POST',
      headers: authHeaders(PATH, FOX_API_KEY),
      body: JSON.stringify({
        sn: FOX_SN, year, month, dimension: 'month',
        variables: ['generation', 'feedin', 'gridConsumption'],
      }),
    });
    const text = await r.text();
    let j;
    try { j = JSON.parse(text); } catch { return { ok: false, error: `Resposta inesperada da Fox (HTTP ${r.status}): ${text.slice(0, 120)}` }; }
    if (j.errno !== 0) return { ok: false, errno: j.errno, error: `Fox errno ${j.errno}: ${j.msg || 'sem mensagem'}` };
    const data = {};
    for (const v of j.result || []) data[v.variable] = v.values; // um valor (kWh) por dia
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: 'Falha a contactar a Fox: ' + e.message };
  }
}

module.exports = { foxReport };
