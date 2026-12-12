'use strict';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../src/Index.html', import.meta.url), 'utf8');
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];

// A minimal DOM exercises the actual inline script without adding a browser library.
class Element {
  constructor() {
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.children = [];
    this.attributes = {};
    this.events = {};
    this.classList = { toggle() {} };
  }

  set innerHTML(value) {
    throw new Error('Untrusted HTML must never be rendered with innerHTML: ' + value);
  }

  setAttribute(name, value) { this.attributes[name] = value; }
  appendChild(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  addEventListener(name, callback) { this.events[name] = callback; }
  trigger(name) { this.events[name]({ preventDefault() {} }); }
}

function page(options = {}) {
  const elements = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)]
    .map((match) => [match[1], new Element()]));
  ['status', 'result', 'previous-toggle', 'previous-pins'].forEach((id) => {
    elements[id].hidden = true;
  });
  elements['site-options'].textContent = JSON.stringify(options.sites || [{ id: '99', label: '架空予約サイト' }]);
  const calls = [];
  let success;
  let failure;
  const runner = {
    withSuccessHandler(callback) { success = callback; return runner; },
    withFailureHandler(callback) { failure = callback; return runner; },
    lookupPins(siteId, reservationId) {
      calls.push({ siteId, reservationId, success, failure });
    }
  };
  const context = {
    document: {
      getElementById(id) { return elements[id]; },
      createElement() { return new Element(); }
    }
  };
  if (!options.noGoogle) context.google = { script: { run: runner } };
  vm.runInNewContext(script, context);
  function submit(reservationId = 'POC-OK') {
    elements['site-id'].value = '99';
    elements['reservation-id'].value = reservationId;
    elements['lookup-form'].trigger('submit');
  }
  return { elements, calls, submit };
}

function successData() {
  return {
    ok: true,
    data: {
      space_name: '<img src=x onerror=alert(1)> 会議室',
      current_pin: { pin: '0123', valid_from: '2026-12-01' },
      previous_pins: [
        { pin: '0456', valid_from: '2026-11-01' },
        { pin: '0789', valid_from: '2026-10-01' },
        { pin: '0000', valid_from: '2026-09-01' }
      ]
    }
  };
}

test('renders leading zero PIN and treats external room name as plain text', () => {
  const ui = page();
  ui.submit('  POC-OK  ');
  assert.equal(ui.calls[0].reservationId, 'POC-OK');
  assert.equal(ui.elements['submit-button'].disabled, true);
  ui.calls[0].success(successData());
  assert.equal(ui.elements['submit-button'].disabled, false);
  assert.equal(ui.elements.result.hidden, false);
  assert.equal(ui.elements['current-pin'].textContent, '0123');
  assert.equal(ui.elements['space-name'].textContent, '<img src=x onerror=alert(1)> 会議室');
  assert.equal(ui.elements['current-valid-from'].textContent, '有効開始日：2026-12-01');
});

test('previous PINs are rendered only after disclosure and capped at two', () => {
  const ui = page();
  ui.submit();
  ui.calls[0].success(successData());
  assert.equal(ui.elements['previous-pins'].hidden, true);
  assert.equal(ui.elements['previous-list'].children.length, 0);
  ui.elements['previous-toggle'].trigger('click');
  assert.equal(ui.elements['previous-pins'].hidden, false);
  assert.equal(ui.elements['previous-toggle'].attributes['aria-expanded'], 'true');
  assert.equal(ui.elements['previous-list'].children.length, 2);
  assert.equal(ui.elements['previous-list'].children[0].children[0].textContent, '0456');
  ui.elements['previous-toggle'].trigger('click');
  assert.equal(ui.elements['previous-pins'].hidden, true);
  assert.equal(ui.elements['previous-list'].children.length, 0);
});

test('new submission clears previous PINs immediately and errors never expose raw detail', () => {
  const ui = page();
  ui.submit();
  ui.calls[0].success(successData());
  ui.elements['previous-toggle'].trigger('click');
  ui.submit('POC-MISSING');
  assert.equal(ui.elements.result.hidden, true);
  assert.equal(ui.elements['current-pin'].textContent, '');
  assert.equal(ui.elements['previous-list'].children.length, 0);
  ui.calls[1].success({ ok: false, error: { code: 'NOT_FOUND', message: 'Cancelled: secret internal reason' } });
  assert.equal(ui.elements.result.hidden, true);
  assert.equal(ui.elements.status.attributes.role, 'alert');
  assert.doesNotMatch(ui.elements.status.textContent, /Cancelled|secret/);
});

test('input changes invalidate an in-flight result and duplicate submits are blocked', () => {
  const ui = page();
  ui.submit();
  ui.submit();
  assert.equal(ui.calls.length, 1);
  ui.elements['reservation-id'].value = 'POC-NEXT';
  ui.elements['reservation-id'].trigger('input');
  assert.equal(ui.elements['submit-button'].disabled, true);
  ui.calls[0].success(successData());
  assert.equal(ui.elements['submit-button'].disabled, false);
  assert.equal(ui.elements.result.hidden, true);
  assert.equal(ui.elements['current-pin'].textContent, '');
  assert.match(ui.elements.status.textContent, /もう一度/);
});

test('editing either field clears a displayed PIN', () => {
  for (const [field, event] of [['reservation-id', 'input'], ['site-id', 'change']]) {
    const ui = page();
    ui.submit();
    ui.calls[0].success(successData());
    ui.elements[field].trigger(event);
    assert.equal(ui.elements.result.hidden, true);
    assert.equal(ui.elements['current-pin'].textContent, '');
    assert.equal(ui.elements['space-name'].textContent, '');
  }
});

test('RPC failures and malformed responses clear the UI without exposing exception text', () => {
  const ui = page();
  ui.submit();
  ui.calls[0].failure(new Error('Secret upstream token'));
  assert.equal(ui.elements['submit-button'].disabled, false);
  assert.equal(ui.elements.result.hidden, true);
  assert.doesNotMatch(ui.elements.status.textContent, /Secret|token/);
  ui.submit();
  ui.calls[1].success({ ok: true, data: { space_name: '会議室', current_pin: { pin: 123 } } });
  assert.equal(ui.elements.result.hidden, true);
  assert.equal(ui.elements['current-pin'].textContent, '');
});

test('invalid or unavailable configuration prevents lookup', () => {
  const ui = page();
  for (const value of ['', '  ', 'x'.repeat(129)]) ui.submit(value);
  assert.equal(ui.calls.length, 0);
  const empty = page({ sites: [] });
  assert.equal(empty.elements['submit-button'].disabled, true);
  const offline = page({ noGoogle: true });
  offline.submit();
  assert.equal(offline.elements['submit-button'].disabled, false);
  assert.equal(offline.elements.status.attributes.role, 'alert');
});
