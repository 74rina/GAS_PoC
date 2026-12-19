import assert from 'node:assert/strict';
import test from 'node:test';
import { API_URL, createGas, response, sample } from './gas-harness.js';

test('GAS returns only approved fields, preserves zeroes and truncates previous PINs', () => {
  const data = sample();
  data.customer_email = 'fictional@example.test';
  data.secret = 'DO-NOT-RETURN';
  data.current_pin.valid_to = '2027-01-01';
  data.current_pin.internal_id = 'PRIVATE';
  const gas = createGas({ fetch: () => response(200, data) });
  const result = gas.lookup();
  assert.deepEqual(result, {
    ok: true,
    data: {
      space_name: 'PoC用会議室',
      current_pin: { pin: '0123', valid_from: '2026-12-01' },
      previous_pins: data.previous_pins.slice(0, 2),
    },
  });
  assert.equal(gas.calls.length, 1);
});

test('invalid reservation types, lengths, controls and malformed Unicode fail before fetch', () => {
  const gas = createGas();
  for (const reservation of [
    123, null, {}, [], '', '   ', 'x'.repeat(129),
    'x\ny', 'x\u0000y', 'x\u0085y', '\tPOC-OK', 'POC-OK\n', '\ud800', '\udc00',
  ]) {
    assert.equal(gas.lookup(reservation).error.code, 'INVALID_INPUT');
  }
  assert.equal(gas.calls.length, 0);
});

test('space IDs outside the supported decimal integer range fail before fetch', () => {
  const gas = createGas();
  for (const space of [
    123, null, [], {}, '', '   ', '0'.repeat(65),
    '1\n2', '1\u00002', '1\u00852', '1\n', '\ud800',
    'abc', '1x', '1.5', '1e2', '0x10', '０１', '9007199254740993', '-9007199254740992',
  ]) {
    assert.equal(gas.lookup('POC-OK', space).error.code, 'INVALID_INPUT');
  }
  assert.equal(gas.calls.length, 0);
});

test('lookup sends the exact JSON fields by POST to the approved URL without a query', () => {
  const gas = createGas();
  assert.equal(gas.lookup('0012345678', '1').ok, true);
  assert.equal(gas.calls.length, 1);
  const { url, options: { payload, ...options } } = gas.calls[0];
  assert.equal(url, API_URL);
  assert.deepEqual(options, {
    method: 'post',
    contentType: 'application/json',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    muteHttpExceptions: true, followRedirects: false, validateHttpsCertificates: true,
  });
  assert.deepEqual(JSON.parse(payload), { site_id: 1, reservation_id_at_site: '0012345678' });
});

test('JSON preserves nonnumeric reservation characters and sends safe decimal site IDs as integers', () => {
  const reservation = '予約 & site_id=other/#?+"😀';
  const longestReservation = 'x'.repeat(128);
  for (const [input, space, expectedReservation, expectedSite] of [
    [' ' + reservation + ' ', ' +001 ', reservation, 1],
    [longestReservation, '9007199254740991', longestReservation, Number.MAX_SAFE_INTEGER],
    ['POC-OK', '-1', 'POC-OK', -1],
    ['POC-OK', '0', 'POC-OK', 0],
  ]) {
    const gas = createGas();
    assert.equal(gas.lookup(input, space).ok, true);
    assert.equal(gas.calls[0].url, API_URL);
    assert.deepEqual(JSON.parse(gas.calls[0].options.payload), {
      site_id: expectedSite, reservation_id_at_site: expectedReservation,
    });
  }
});

test('missing and unapproved API URLs fail without fetching', () => {
  for (const options of [
    { approveUrl: false },
    { properties: { LOOKUP_API_URL: null } },
    { properties: { LOOKUP_API_URL: undefined } },
    { properties: { LOOKUP_API_URL: '' } },
  ]) {
    const gas = createGas(options);
    assert.equal(gas.lookup().error.code, 'CONFIG_ERROR');
    assert.equal(gas.calls.length, 0);
  }
  const approved = createGas();
  assert.equal(approved.lookup().ok, true);
  assert.equal(approved.calls.length, 1);
});

test('URL variants and arbitrary destinations are rejected', () => {
  for (const url of [
    API_URL.replace('https:', 'http:'), API_URL + '?x=1', API_URL + '#fragment', API_URL + '/',
    API_URL.replace('api.example.test', 'api.example.test.evil.test'),
    API_URL.replace('https://', 'https://user:pass@'), 'https://127.0.0.1/api/v1/public/keybox_pins/lookup',
    'https://evil.example.test/api/v1/public/keybox_pins/lookup',
  ]) {
    const gas = createGas({ properties: { LOOKUP_API_URL: url } });
    assert.equal(gas.lookup().error.code, 'CONFIG_ERROR');
    assert.equal(gas.calls.length, 0);
  }
});

test('HTTP failures return fixed messages and never parse or expose raw error details', () => {
  for (const [status, code] of [[404, 'NOT_FOUND'], [422, 'INVALID_INPUT'], [429, 'RATE_LIMITED'],
    [500, 'UPSTREAM_ERROR'], [301, 'UPSTREAM_ERROR'], [302, 'UPSTREAM_ERROR'],
    [401, 'UPSTREAM_ERROR'], [403, 'UPSTREAM_ERROR'], [204, 'UPSTREAM_ERROR']]) {
    const gas = createGas({ fetch: () => ({
      getResponseCode: () => status,
      getContentText: () => { throw new Error('Must not parse failed response'); },
    }) });
    const result = gas.lookup();
    assert.equal(result.error.code, code);
    assert.deepEqual(Object.keys(result), ['ok', 'error']);
    assert.equal(result.ok, false);
  }
  const failures = ['nonexistent', 'cancelled', 'outside-window', 'ambiguous'].map(reason => (
    createGas({ fetch: () => response(404, { reason, pin: 'DO-NOT-RETURN' }) }).lookup()
  ));
  for (const result of failures) assert.deepEqual(result, failures[0]);
});

test('network and service failures are sanitized without sensitive exception strings', () => {
  const gas = createGas({ fetch: () => { throw new Error('SECRET reservation=POC-OK token=private pin=0123'); } });
  const result = gas.lookup();
  assert.equal(result.error.code, 'NETWORK_ERROR');
  assert.doesNotMatch(JSON.stringify(result), /SECRET|POC-OK|private|0123/);
  gas.context.PropertiesService.getScriptProperties = () => { throw new Error('PRIVATE SETTINGS'); };
  assert.equal(gas.lookup().error.code, 'CONFIG_ERROR');
  assert.equal(gas.logs.some(log => /SECRET|POC-OK|private|0123|PRIVATE SETTINGS/.test(log)), false);
});

test('lookup does not log reservation numbers, PINs or authentication information', () => {
  const reservation = '0012345678';
  const data = { ...sample(), token: 'AUTH-TOKEN-DO-NOT-LOG' };
  const gas = createGas({ fetch: () => response(200, data) });
  assert.equal(gas.lookup(reservation).ok, true);
  const sensitiveValues = [reservation, data.current_pin.pin, ...data.previous_pins.map(pin => pin.pin), data.token];
  for (const value of sensitiveValues) {
    assert.equal(gas.logs.some(log => log.includes(value)), false, 'Lookup logged sensitive data');
  }
});

test('malformed JSON, oversized responses and invalid response shapes are rejected', () => {
  for (const raw of ['<html>error</html>', '{', 'null', '[]', 'x'.repeat(65537)]) {
    assert.equal(createGas({ fetch: () => response(200, raw, true) }).lookup().error.code, 'UPSTREAM_ERROR');
  }
  const mutations = [
    d => { delete d.space_name; }, d => { d.space_name = ' '; }, d => { d.space_name = 'x'.repeat(201); },
    d => { d.space_name = 'x\u0000y'; }, d => { d.current_pin = null; }, d => { d.current_pin = []; },
    d => { d.current_pin.pin = 123; }, d => { d.current_pin.pin = '12ab'; }, d => { d.current_pin.pin = ''; },
    d => { d.current_pin.pin = '0'.repeat(17); }, d => { d.current_pin.valid_from = '2026-02-30'; },
    d => { d.current_pin.valid_from = '2026-2-01'; }, d => { d.current_pin.valid_from = '2026-12-01T00:00:00Z'; },
    d => { delete d.previous_pins; }, d => { d.previous_pins = {}; }, d => { d.previous_pins = [null]; },
    d => { d.previous_pins[2].pin = 987; }, d => { d.previous_pins = Array(101).fill(d.current_pin); },
  ];
  for (const mutate of mutations) {
    const data = sample(); mutate(data);
    assert.equal(createGas({ fetch: () => response(200, data) }).lookup().error.code, 'UPSTREAM_ERROR');
  }
  const noHistory = sample(); noHistory.previous_pins = [];
  assert.deepEqual(createGas({ fetch: () => response(200, noHistory) }).lookup().data.previous_pins, []);
});

test('doGet serves static HTML without lookup data and uses default framing unless explicitly enabled', () => {
  const gas = createGas({ approveUrl: false, properties: { LOOKUP_API_URL: null } });
  gas.doGet();
  assert.equal(gas.html.fileName, 'Index');
  assert.equal(gas.html.frameMode, null);
  assert.deepEqual(gas.html.meta, [['viewport', 'width=device-width, initial-scale=1']]);
  assert.equal(gas.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(gas.html), /api\.example\.test|POC-OK|POC-SPACE/);
  assert.equal(gas.lookup().error.code, 'CONFIG_ERROR');
  assert.equal(gas.calls.length, 0);
  const embedded = createGas({ properties: { ALLOW_IFRAME_EMBEDDING: 'true' } });
  embedded.doGet();
  assert.equal(embedded.html.frameMode, 'ALLOWALL');
  const uppercase = createGas({ properties: { ALLOW_IFRAME_EMBEDDING: 'TRUE' } });
  uppercase.doGet();
  assert.equal(uppercase.html.frameMode, null);
});
