// N156 fix (N184): descoberta de testes sem glob da shell. O glob
// `test/*.test.js` dependia da shell (sem expansão em cmd.exe), só via o
// nível de cima e só .js — um teste em subpasta ou .mjs ficava fora em
// silêncio. Aqui a lista é recursiva, ordenada e igual em qualquer shell.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
function collectTests(dir = path.join(ROOT, 'test')) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return collectTests(p);
      return /\.test\.(js|mjs|cjs)$/.test(e.name) ? [p] : [];
    })
    .sort();
}
if (require.main === module) {
  const files = collectTests();
  if (!files.length) { console.error('run-tests: nenhum teste encontrado em test/'); process.exit(1); }
  const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}
module.exports = { collectTests };
