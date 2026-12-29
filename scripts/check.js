// N156 A11: verificação offline e reproduzível (sem rede, sem segredos).
// Falha (exit 1) se: lockfile divergir do package.json, dependência não
// estiver fixada em versão exata, biblioteca browser não tiver versão+SRI,
// algum JS tiver erro de sintaxe, JSON inválido, ou README perder secções
// de instalação/env/backup/restore/rollback.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
function read(root, p) { return fs.readFileSync(path.join(root, p), 'utf8'); }
function check(root = ROOT) {
  const problems = [];
  const pkg = JSON.parse(read(root, 'package.json'));
  let lock;
  try { lock = JSON.parse(read(root, 'package-lock.json')); }
  catch { problems.push('package-lock.json em falta ou inválido'); }
  if (!pkg.engines || !pkg.engines.node) problems.push('engines.node em falta');
  if (!pkg.scripts || !pkg.scripts.test || !pkg.scripts.check) problems.push('scripts test/check em falta');
  for (const [name, version] of Object.entries(pkg.dependencies || {})) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`dependência não fixada: ${name}@${version}`);
    const entry = lock && lock.packages && lock.packages['node_modules/' + name];
    if (!entry) problems.push(`lockfile sem ${name}`);
    else {
      if (entry.version !== version) problems.push(`lockfile ${name} ${entry.version} != package.json ${version}`);
      if (!entry.resolved || !entry.resolved.includes(version)) problems.push(`lockfile ${name} sem resolved da versão`);
      if (!entry.integrity || !entry.integrity.startsWith('sha512-')) problems.push(`lockfile ${name} sem integrity sha512`);
    }
  }
  // Bibliotecas browser: versão exata no URL + SRI sha512 associado.
  const html = read(root, 'index.html');
  const libs = [
    ['xlsx', /xlsx-(\d+\.\d+\.\d+)\/[^"']*" integrity="sha512-/],
    ['Chart.js', /Chart\.js\/(\d+\.\d+\.\d+)\/[^"']*" integrity="sha512-/],
    ['pdf.js', /pdf\.js\/(\d+\.\d+\.\d+)\/pdf\.min\.mjs',\s*'sha512-/],
    ['pdf.js worker', /pdf\.js\/(\d+\.\d+\.\d+)\/pdf\.worker\.min\.mjs',\s*'sha512-/],
  ];
  for (const [name, re] of libs) if (!re.test(html)) problems.push(`biblioteca browser sem versão+SRI: ${name}`);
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
  console.log('check OK: lockfile, versões browser+SRI, sintaxe, JSON e README verificados (offline).');
}
module.exports = { check };
