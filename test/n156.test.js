// N156 A11: lockfile/versões fixadas, scripts test/check, README/runbook,
// testes offline com fixtures sintéticas. Entrada: ficheiros do repo;
// estado inicial: base pós-N155; esperado: check passa e deteta adulteração;
// persistido: nada (só leitura); evidência: asserções abaixo.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check } = require('../scripts/check.js');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('lockfile fixa dependência exata com resolved+integrity; engines/scripts', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.strictEqual(pkg.dependencies['@upstash/redis'], '1.34.3');
  const entry = lock.packages['node_modules/@upstash/redis'];
  assert.strictEqual(entry.version, '1.34.3');
  assert.match(entry.resolved, /redis-1\.34\.3\.tgz$/);
  assert.match(entry.integrity, /^sha512-/);
  assert.strictEqual(lock.packages['node_modules/crypto-js'].version, '4.2.0');
  assert.match(lock.packages['node_modules/crypto-js'].integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  assert.ok(pkg.engines.node && pkg.scripts.test && pkg.scripts.check);
  assert.strictEqual(pkg.scripts.test, 'node scripts/run-tests.js'); // descoberta recursiva, sem glob da shell
  assert.doesNotMatch(pkg.scripts.test + pkg.scripts.check, /\*/);
});

test('check offline passa no repo e deteta lockfile/README adulterados', () => {
  assert.deepStrictEqual(check(ROOT), []);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'n156-'));
  for (const f of ['package.json', 'package-lock.json', 'index.html', 'README.md'])
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  const lock = JSON.parse(fs.readFileSync(path.join(tmp, 'package-lock.json'), 'utf8'));
  lock.packages['node_modules/@upstash/redis'].version = '9.9.9';
  fs.writeFileSync(path.join(tmp, 'package-lock.json'), JSON.stringify(lock));
  fs.writeFileSync(path.join(tmp, 'README.md'), '# sem secções\n');
  const problems = check(tmp);
  assert.ok(problems.some((p) => p.includes('lockfile')), problems.join(';'));
  assert.ok(problems.some((p) => p.includes('README')), problems.join(';'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('bibliotecas browser com versão exata e SRI, sem latest', () => {
  const html = read('index.html');
  for (const v of ['xlsx-0.20.3', 'Chart.js/4.4.1', 'pdf.js/6.5.438'])
    assert.ok(html.includes(v), v);
  assert.ok((html.match(/sha512-/g) || []).length >= 4);
  assert.doesNotMatch(html, /cdn[^"']*latest/);
});

test('README cobre instalação/env/testes/backup/restore/rollback e decisões', () => {
  const readme = read('README.md');
  for (const s of ['npm ci', 'npm run check', 'DASH_SESSION_SECRET', 'Backup', 'Restore', 'Rollback', '409', 'idempotente'])
    assert.ok(readme.includes(s), s);
  assert.match(readme, /CI, cobertura mínima e modularizar/); // decisões do Fred (operador), não tomadas
  assert.match(readme, /Decisões pendentes \(Fred, operador\)/);
  assert.match(readme, /A12 ainda está pendente/);
  assert.doesNotMatch(readme, /A1–A12/); // A12 não está coberto nem feito
});

test('suite A1-A11 presente e offline, A12 pendente (sem rede real nos testes)', () => {
  const files = fs.readdirSync(path.join(ROOT, 'test'));
  for (const n of [146,147,148,149,150,151,152,153,154,155])
    assert.ok(files.some((f) => f.startsWith(`n${n}`)), `fixture A${n - 145} em falta`);
  for (const f of files) {
    const src = read(path.join('test', f));
    assert.doesNotMatch(src, /fetch\(\s*['"]https?:|require\(['"](?:node:)?(?:https?|net)['"]\)/, `${f} usa rede real`);
  }
});
