// N156 A11: verificação offline e reproduzível (sem rede, sem segredos).
// N183: sem falso verde — TODAS as entradas do lockfile (incl. transitivas)
// têm de ter versão exata, resolved e integrity sha512 válida e igual ao
// hash fixado abaixo; TODOS os scripts externos do index.html têm de estar
// na lista fixada URL+SRI (script CDN novo ou SRI adulterado falha).
// Atualizar uma dependência/biblioteca exige atualizar deliberadamente o
// hash fixado aqui, na mesma alteração. Este check NÃO descarrega nada:
// não prova que o CDN/registo serve hoje esses bytes nem que `npm ci`
// passa — isso confirma-se na instalação limpa/preview.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
function read(root, p) { return fs.readFileSync(path.join(root, p), 'utf8'); }
function validSha512(s) {
  return typeof s === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(s)
    && Buffer.from(s.slice(7), 'base64').length === 64;
}
// Hashes fixados (integrity do registo npm / SRI dos bytes servidos).
const PINNED_LOCK = {
  'node_modules/@upstash/redis': 'sha512-VT25TyODGy/8ljl7GADnJoMmtmJ1F8d84UXfGonRRF8fWYJz7+2J6GzW+a6ETGtk4OyuRTt7FRSvFG5GvrfSdQ==',
  'node_modules/crypto-js': 'sha512-KALDyEYgpY+Rlob/iriUtjV6d5Eq+Y191A5g4UqLAi8CyGP9N1+FdVbkc1SxKc2r4YAYqG8JzO2KGL+AizD70Q==',
};
const PINNED_CDN = {
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js':
    'sha512-AXreDm/maQt99+BKeuV5VUY8x0xBAZPX6OYenHRlRwG/C35PKcZ7GQXITTR8Zf3cLHeTfwVDLEMBBPf7laKtAA==',
  'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js':
    'sha512-CQBWl4fJHWbryGE+Pc7UAxWMUMNMWzWxF4SQo9CgkJIN1kx6djDQZjh3Y8SZ1d+6I+1zze6Z7kHXO7q3UyZAWw==',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/6.5.438/pdf.min.mjs':
    'sha512-/WiBJssf6ldE//ANZJUX+4cUV5Hnr9jL7pddDrXDPkdG6nfKnGTo36mCTTIkqeTjSFaU8Pf66awaI2qyd9s7OQ==',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/6.5.438/pdf.worker.min.mjs':
    'sha512-8IC+z+jK6Isy+pdJkwooWZKNJEZixiwEsKbaoPRQzf57v2zQWWPeKqBNWCpDolbjr93LIS4UKmhQBSMxOHg7lg==',
};
// Exceção conhecida e documentada: CSS do Google Fonts é dinâmico e não
// admite SRI; contido pela CSP. Qualquer outro stylesheet externo falha.
const STYLESHEET_ALLOW = ['https://fonts.googleapis.com/css2?'];
function check(root = ROOT) {
  const problems = [];
  const pkg = JSON.parse(read(root, 'package.json'));
  let lock;
  try { lock = JSON.parse(read(root, 'package-lock.json')); }
  catch { problems.push('package-lock.json em falta ou inválido'); }
  if (!pkg.engines || !pkg.engines.node) problems.push('engines.node em falta');
  if (!pkg.scripts || !pkg.scripts.test || !pkg.scripts.check) problems.push('scripts test/check em falta');
  else if (/\*/.test(pkg.scripts.test) || /\*/.test(pkg.scripts.check))
    problems.push('scripts test/check com glob da shell (descoberta não reproduzível)');
  for (const [name, version] of Object.entries(pkg.dependencies || {}))
    if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`dependência não fixada: ${name}@${version}`);
  if (lock) {
    if (lock.name !== pkg.name || lock.version !== pkg.version)
      problems.push('lockfile name/version diverge do package.json');
    const rootEntry = (lock.packages || {})[''] || {};
    if (JSON.stringify(rootEntry.dependencies || {}) !== JSON.stringify(pkg.dependencies || {}))
      problems.push('lockfile (raiz) dependencies diverge do package.json');
    for (const [where, entry] of Object.entries(lock.packages || {})) {
      if (where === '') continue;
      if (!/^\d+\.\d+\.\d+$/.test(entry.version || ''))
        problems.push(`lockfile ${where} sem versão exata`);
      if (!entry.resolved || !entry.resolved.startsWith('https://') || !entry.resolved.includes(entry.version || '\0'))
        problems.push(`lockfile ${where} sem resolved https da versão`);
      if (!validSha512(entry.integrity))
        problems.push(`lockfile ${where} sem integrity sha512 válida`);
      else if (PINNED_LOCK[where] && entry.integrity !== PINNED_LOCK[where])
        problems.push(`lockfile ${where} integrity diverge do hash fixado`);
      else if (!PINNED_LOCK[where])
        problems.push(`lockfile ${where} sem hash fixado em scripts/check.js`);
      for (const dep of Object.keys(entry.dependencies || {}))
        if (!(lock.packages || {})['node_modules/' + dep])
          problems.push(`lockfile ${where} depende de ${dep} sem entrada no lockfile`);
    }
    for (const name of Object.keys(pkg.dependencies || {})) {
      const entry = (lock.packages || {})['node_modules/' + name];
      if (!entry) problems.push(`lockfile sem ${name}`);
      else if (entry.version !== pkg.dependencies[name])
        problems.push(`lockfile ${name} ${entry.version} != package.json ${pkg.dependencies[name]}`);
    }
  }
  // Bibliotecas browser: enumerar TODOS os scripts externos e fetchBlob;
  // cada um tem de estar fixado URL+SRI exatos. SRI solto inválido falha.
  const html = read(root, 'index.html');
  for (const m of html.matchAll(/sha512-[A-Za-z0-9+/=]*/g))
    if (!validSha512(m[0])) problems.push(`SRI inválido no index.html: ${m[0].slice(0, 24)}…`);
  const seenCdn = new Set();
  for (const m of html.matchAll(/<script[^>]+src="(https:[^"]+)"([^>]*)>/g)) {
    const [, url, rest] = m;
    const sri = (rest.match(/integrity="([^"]+)"/) || [])[1];
    if (!PINNED_CDN[url]) problems.push(`script externo não fixado: ${url}`);
    else if (sri !== PINNED_CDN[url]) problems.push(`script externo SRI diverge do fixado: ${url}`);
    seenCdn.add(url);
  }
  for (const m of html.matchAll(/fetchBlob\(\s*'(https:[^']+)',\s*'([^']+)'\)/g)) {
    const [, url, sri] = m;
    if (!PINNED_CDN[url]) problems.push(`fetchBlob externo não fixado: ${url}`);
    else if (sri !== PINNED_CDN[url]) problems.push(`fetchBlob SRI diverge do fixado: ${url}`);
    seenCdn.add(url);
  }
  for (const url of Object.keys(PINNED_CDN))
    if (!seenCdn.has(url)) problems.push(`biblioteca browser fixada em falta no index.html: ${url}`);
  for (const m of html.matchAll(/<link[^>]+href="(https:[^"]+)"[^>]*rel="stylesheet"[^>]*>/g))
    if (!STYLESHEET_ALLOW.some((p) => m[1].startsWith(p)))
      problems.push(`stylesheet externo sem SRI nem exceção documentada: ${m[1]}`);
  if (/cdn[^"']*latest/.test(html)) problems.push('CDN com latest (não reproduzível)');
  // Sintaxe de todos os JS e JSON do repo (offline).
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]);
  for (const file of walk(root)) {
    const rel = path.relative(root, file);
    if (file.endsWith('.js')) {
      try { new vm.Script(fs.readFileSync(file, 'utf8'), { filename: rel }); }
      catch (e) { problems.push(`sintaxe: ${rel}: ${e.message}`); }
    } else if (file.endsWith('.json') || file.endsWith('.webmanifest')) {
      try { JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch { problems.push(`JSON inválido: ${rel}`); }
    }
  }
  const readme = read(root, 'README.md');
  for (const section of ['Instalação limpa', 'Variáveis de ambiente', 'Testes', 'Backup', 'Restore', 'Rollback'])
    if (!readme.includes(section)) problems.push(`README sem secção: ${section}`);
  return problems;
}
if (require.main === module) {
  const problems = check();
  if (problems.length) { console.error('check FALHOU:\n- ' + problems.join('\n- ')); process.exit(1); }
  console.log('check OK: lockfile (todas as entradas, hashes fixados), CDN fixado+SRI, sintaxe, JSON e README verificados offline. Não descarrega npm/CDN nem prova npm ci/preview.');
}
module.exports = { check, validSha512, PINNED_LOCK, PINNED_CDN };
