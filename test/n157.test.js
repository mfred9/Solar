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
  assert.match(html, /ok \? 'polite' : 'assertive'/);
  assert.match(html, /:focus-visible/);
  assert.match(html, /prefers-reduced-motion: reduce\) \{ \*, \*::before/);
});
test('canvas resumo, tabelas scope, labels for', () => {
  assert.ok((html.match(/role="img" aria-label=/g) || []).length >= 7);
  assert.equal((html.match(/chart-summary/g) || []).length, 7);
  assert.match(html, /chartSummary/); assert.match(html, /scope="col"/);
  assert.match(html, /<label for="f_ini">/); assert.match(html, /<label for="pw">/);
});
