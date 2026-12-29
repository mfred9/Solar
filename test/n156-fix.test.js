// N156 fix: N183 lockfile integrity/CDN sem falso verde; N184 README/teste
// sem sobrestimar glob/rollback. Entrada sintética: cópias adulteradas em
// tmp; esperado: check falha em cada adulteração; persistido: nada.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, validSha512 } = require('../scripts/check.js');
const { collectTests } = require('../scripts/run-tests.js');
const ROOT = path.join(__dirname, '..');
function tmpRepo(mutate) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'n156fix-'));
  for (const f of ['package.json', 'package-lock.json', 'index.html', 'README.md'])
    fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
  mutate(tmp);
  const problems = check(tmp);
  fs.rmSync(tmp, { recursive: true, force: true });
  return problems;
}
const editJson = (tmp, f, fn) => {
  const p = path.join(tmp, f); const o = JSON.parse(fs.readFileSync(p, 'utf8'));
  fn(o); fs.writeFileSync(p, JSON.stringify(o));
};
const editHtml = (tmp, fn) => {
  const p = path.join(tmp, 'index.html');
  fs.writeFileSync(p, fn(fs.readFileSync(p, 'utf8')));
};

test('N183: transitiva sem integrity, integrity falsa ou trocada falha', () => {
  assert.deepStrictEqual(check(ROOT), []);
  let p = tmpRepo((tmp) => editJson(tmp, 'package-lock.json',
    (l) => { delete l.packages['node_modules/crypto-js'].integrity; }));
  assert.ok(p.some((x) => x.includes('crypto-js') && x.includes('integrity')), p.join(';'));
  p = tmpRepo((tmp) => editJson(tmp, 'package-lock.json',
    (l) => { l.packages['node_modules/crypto-js'].integrity = 'sha512-falso'; }));
  assert.ok(p.some((x) => x.includes('crypto-js')), p.join(';'));
  // Formato válido mas hash diferente do fixado também falha.
  const other = 'sha512-' + Buffer.alloc(64, 7).toString('base64');
  assert.ok(validSha512(other));
  p = tmpRepo((tmp) => editJson(tmp, 'package-lock.json',
    (l) => { l.packages['node_modules/@upstash/redis'].integrity = other; }));
  assert.ok(p.some((x) => x.includes('diverge do hash fixado')), p.join(';'));
  // Entrada nova no lockfile sem hash fixado falha (não entra em silêncio).
  p = tmpRepo((tmp) => editJson(tmp, 'package-lock.json', (l) => {
    l.packages['node_modules/nova'] = { version: '1.0.0', resolved: 'https://registry.npmjs.org/nova/-/nova-1.0.0.tgz', integrity: other };
  }));
  assert.ok(p.some((x) => x.includes('sem hash fixado')), p.join(';'));
});

test('N183: SRI falso, script CDN novo ou stylesheet novo falha', () => {
  let p = tmpRepo((tmp) => editHtml(tmp, (h) => h.replace(/sha512-[A-Za-z0-9+/=]+/g, 'sha512-falso')));
  assert.ok(p.some((x) => x.includes('SRI inválido')), p.join(';'));
  p = tmpRepo((tmp) => editHtml(tmp, (h) => h + '<script src="https://evil.example/x.js"></script>'));
  assert.ok(p.some((x) => x.includes('script externo não fixado')), p.join(';'));
  const other = 'sha512-' + Buffer.alloc(64, 9).toString('base64');
  p = tmpRepo((tmp) => editHtml(tmp, (h) => h.replace(/sha512-[A-Za-z0-9+/=]+/, other)));
  assert.ok(p.some((x) => x.includes('SRI diverge do fixado')), p.join(';'));
  p = tmpRepo((tmp) => editHtml(tmp, (h) =>
    h.replace('</head>', '<link href="https://evil.example/x.css" rel="stylesheet"></head>')));
  assert.ok(p.some((x) => x.includes('stylesheet externo')), p.join(';'));
});

test('N184: descoberta de testes recursiva sem glob da shell', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'n156glob-'));
  fs.mkdirSync(path.join(tmp, 'sub'), { recursive: true });
  for (const f of ['a.test.js', 'sub/b.test.js', 'c.test.mjs', 'helper.js', 'sub/nota.txt'])
    fs.writeFileSync(path.join(tmp, f), '');
  const found = collectTests(tmp).map((f) => path.relative(tmp, f));
  assert.deepStrictEqual(found, ['a.test.js', 'c.test.mjs', path.join('sub', 'b.test.js')]);
  fs.rmSync(tmp, { recursive: true, force: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.doesNotMatch(pkg.scripts.test + pkg.scripts.check, /\*/);
  // Glob reintroduzido nos scripts volta a falhar no check.
  const p = tmpRepo((tmp2) => editJson(tmp2, 'package.json',
    (o) => { o.scripts.test = 'node --test test/*.test.js'; }));
  assert.ok(p.some((x) => x.includes('glob')), p.join(';'));
});

test('N184: README declara limites de check, cobertura e rollback', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /suite completa/);
  for (const s of ['não prova que', 'presença de ficheiro não', 'ainda não testado de ponta a ponta',
    'NÃO fazem rollback', '409 sem sobrescrever', 'Google Fonts'])
    assert.ok(readme.includes(s), s);
});

test('N184 parcial: README não afirma A12 coberto e decisões são do Fred operador', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /A1–A12/);
  assert.match(readme, /A1–A10/);
  assert.match(readme, /A12 ainda está pendente/);
  assert.match(readme, /nada aqui o cobre/);
  assert.match(readme, /Decisões pendentes \(Fred, operador\)/);
  assert.match(readme, /Quem decide é o Fred/);
  assert.doesNotMatch(readme, /Decisões pendentes \(Frederico\)/);
});
