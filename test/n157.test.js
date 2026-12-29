const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
test('tabs aria/teclado', () => {
  assert.match(html, /role="tablist"/);
  assert.equal((html.match(/role="tab"/g) || []).length, 5);
  assert.equal((html.match(/role="tabpanel"/g) || []).length, 5);
  assert.match(html, /aria-selected/); assert.match(html, /ArrowRight/);
  assert.match(html, /ArrowLeft/); assert.match(html, /'Home'/); assert.match(html, /'End'/);
});
test('live por severidade, foco, reduced-motion', () => {
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /livePolite.*liveAssertive|ok \? 'livePolite' : 'liveAssertive'/);
  assert.match(html, /:focus-visible/);
  assert.match(html, /prefers-reduced-motion: reduce\) \{ \*, \*::before/);
});
test('canvas resumo, tabelas scope, labels for', () => {
  assert.ok((html.match(/role="img" aria-label=/g) || []).length >= 7);
  assert.equal((html.match(/chart-summary/g) || []).length, 7);
  assert.match(html, /chartSummary/); assert.match(html, /scope="col"/);
  assert.match(html, /<label for="f_ini">/); assert.match(html, /<label for="pw">/);
});

test('resumos todas séries, nomes acessíveis, erro fatura, live separadas', () => {
  assert.match(html, /c\.data\.datasets\.map/);
  assert.match(html, /lacunas/); assert.match(html, /Período/);
  for (const id of ['cq1', 'cw1']) assert.match(html, new RegExp('sum-' + id));
  assert.match(html, /aria-label="Dia anterior"/); assert.match(html, /aria-label="Dia seguinte"/);
  assert.match(html, /<label class="sr-only" for="sDay">/);
  assert.match(html, /<label class="sr-only" for="sMonth">/);
  assert.match(html, /<label class="sr-only" for="sYear">/);
  assert.match(html, /aria-describedby="f_chk"/); assert.match(html, /aria-invalid/);
  assert.match(html, /id="livePolite"[^>]*aria-live="polite"/);
  assert.match(html, /id="liveAssertive"[^>]*aria-live="assertive"/);
  assert.doesNotMatch(html, /setAttribute\('aria-live'/);
});

test('helpers gráficos presentes e cq1/cw1 ligados a resumo', () => {
  for (const fn of ['summarizeCanvas', 'pushChart', 'destroyCharts']) assert.match(html, new RegExp('function ' + fn));
  assert.match(html, /const opt =/); assert.match(html, /const kpis =/); assert.match(html, /const HINT =/);
  assert.match(html, /setChart\('q', 'cq1'/); assert.match(html, /setChart\('pow', 'cw1'/);
  assert.match(html, /summarizeCanvas\(canvas, sc\[key\]\)/);
});
