// Validação real de datas AAAA-MM-DD (N148): round-trip, mês/dia reais,
// ini<=fim, duração máxima por tipo e futuro onde aplicável.
// Fuso de referência: Europe/Lisbon, explicitado.
const TZ = 'Europe/Lisbon';
const RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(v) {
  if (typeof v !== 'string') return false;
  const m = RE.exec(v);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;
function validPeriod(ini, fim, maxDays) {
  return validDate(ini) && validDate(fim) && ini <= fim && daysBetween(ini, fim) <= maxDays;
}
function todayLisbon(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
const isFuture = (v, now) => validDate(v) && v > todayLisbon(now);
// ano/mês/dia coerentes (Fox): dia real do mês/ano, sem rolamento.
function validYmd(y, mo, d) {
  if (!Number.isInteger(y)) return false;
  if (mo === undefined) return d === undefined;
  if (!Number.isInteger(mo) || mo < 1 || mo > 12) return false;
  if (d === undefined) return true;
  return validDate(`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
}
// Período Fox com opcionais (N164): só ano, ano+mês ou ano+mês+dia.
// Coerência completa e futuro integral rejeitado: o início do período
// (1 jan / dia 1 do mês / o próprio dia) não pode ser posterior a hoje
// (Europe/Lisbon). O período corrente, parcialmente decorrido, é legítimo:
// a UI pede o ano e o mês correntes e a Fox devolve o decorrido.
function validFoxPeriod(y, mo, d, today = todayLisbon()) {
  if (!Number.isInteger(y) || y < 2015 || y > 2100 || !validYmd(y, mo, d)) return false;
  const ini = `${y}-${String(mo || 1).padStart(2, '0')}-${String(d || 1).padStart(2, '0')}`;
  return validDate(ini) && ini <= today;
}
module.exports = { TZ, validDate, validPeriod, daysBetween, todayLisbon, isFuture, validYmd, validFoxPeriod };
