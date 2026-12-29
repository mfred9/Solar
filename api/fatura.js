// Faturas da luz: só guarda números (período, kWh, valores), nunca nome, morada, NIF nem IBAN.
// Chave: fatura:AAAA-MM-DD (início do período) — gravar a mesma fatura outra vez não duplica.
const db = require('../lib/db');
const { applyApiHeaders } = require('../lib/headers');
const { withLock } = require('../lib/lock');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const { validDate, validPeriod } = require('../lib/dates');
const NF = /^[A-Za-z0-9.\/ -]{0,40}$/;
const money = v => typeof v === 'number' && isFinite(v) && v >= -100000 && v <= 100000;

module.exports = async (req, res) => {
  applyApiHeaders(res);
  if (!(await db.authOk(req, res))) return;
  try {
    const r = db.redis();
    if (req.method !== 'GET' && !validate(req, res)) return; // inválido: 400 sem tocar Redis/lock
    if (req.method !== 'GET') return await withLock(r, 'lock:faturas', () => handle(req, res, r));
    return await handle(req, res, r);
  } catch (e) {
    return res.status(500).json({ error: 'Erro interno. Tente mais tarde.' });
  }
};

async function handle(req, res, r) {
    let removedManual = 0;
    const all = async (clean = true) => {
      const ids = await r.zrange('faturas', 0, -1);
      const rows = ids.length ? await r.mget(...ids.map(i => 'fatura:' + i)) : [];
      // limpeza única: a v1.9 permitia faturas «manuais» (só total e kWh); já não existem e são apagadas
      for (const row of rows) {
        if (clean && row && row.manual === true) { await r.del('fatura:' + row.ini); await r.zrem('faturas', row.ini); removedManual++; }
      }
      return rows.filter(row => row && row.manual !== true);
    };

    if (req.method === 'GET') { const faturas = await all(); return res.status(200).json({ faturas, removedManual }); }

    if (req.method === 'POST') {
      const b = req.body || {};
      // datas de fatura futuras: decisão pendente (N148 §18) — não rejeitar por futuro aqui.
      if (!validPeriod(b.ini, b.fim, 400)) {
        const campo = !validDate(b.ini) ? `ini: ${b.ini}` : !validDate(b.fim) ? `fim: ${b.fim}` : `ini/fim: ${b.ini} a ${b.fim}`;
        return res.status(400).json({ error: `Período inválido (${campo}).` });
      }
      for (const k of ['kwh', 'en', 'pot', 'tax', 'iva', 'total']) {
        if (!money(b[k])) return res.status(400).json({ error: `Valor inválido em «${k}».` });
      }
      const outra = (await all(false)).find(f => f.ini !== b.ini && f.ini <= b.fim && f.fim >= b.ini);
      if (outra) return res.status(409).json({ error: `Sobrepõe-se à fatura de ${outra.ini} a ${outra.fim}. Apague-a primeiro, se for engano.` });
      if (!NF.test(b.nf || '')) return res.status(400).json({ error: 'Número de fatura inválido.' });
      const rec = { ini: b.ini, fim: b.fim, nf: b.nf || '', kwh: b.kwh, en: b.en, pot: b.pot, tax: b.tax, iva: b.iva, total: b.total };
      const existed = await r.get('fatura:' + b.ini);
      if (existed && JSON.stringify(existed) === JSON.stringify(rec)) return res.status(200).json({ status: 'same' });
      await r.set('fatura:' + b.ini, rec);
      await r.zadd('faturas', { score: Number(b.ini.replace(/-/g, '')), member: b.ini });
      return res.status(200).json({ status: existed ? 'updated' : 'added' });
    }

    if (req.method === 'DELETE') {
      const ini = req.query.ini;
      if (!DATE.test(ini || '')) return res.status(400).json({ error: 'Data inválida.' });
      await r.del('fatura:' + ini);
      await r.zrem('faturas', ini);
      return res.status(200).json({ deleted: true });
    }
    return res.status(405).json({ error: 'Método não suportado.' });
}

function validate(req, res) {
  if (req.method === 'DELETE') {
    if (!DATE.test(req.query.ini || '')) { res.status(400).json({ error: 'Data inválida.' }); return false; }
    return true;
  }
  if (req.method !== 'POST') return true;
  const b = req.body || {};
  if (!validPeriod(b.ini, b.fim, 400)) {
    const campo = !validDate(b.ini) ? `ini: ${b.ini}` : !validDate(b.fim) ? `fim: ${b.fim}` : `ini/fim: ${b.ini} a ${b.fim}`;
    res.status(400).json({ error: `Período inválido (${campo}).` }); return false;
  }
  for (const k of ['kwh', 'en', 'pot', 'tax', 'iva', 'total']) {
    if (!money(b[k])) { res.status(400).json({ error: `Valor inválido em «${k}».` }); return false; }
  }
  if (!NF.test(b.nf || '')) { res.status(400).json({ error: 'Número de fatura inválido.' }); return false; }
  return true;
}
