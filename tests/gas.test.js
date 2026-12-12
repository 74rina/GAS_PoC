import assert from 'node:assert/strict';
import test from 'node:test';
import { API_URL, createGas, response, sample } from './gas-harness.js';
import worker from '../mock/worker.js';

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

test('reservation and space types, lengths, controls and malformed Unicode fail before fetch', () => {
  const gas = createGas();
  for (const [reservation, space] of [
    [123, 'POC-SPACE-001'], [null, 'POC-SPACE-001'], [{}, 'POC-SPACE-001'], [[], 'POC-SPACE-001'],
    ['', 'POC-SPACE-001'], ['   ', 'POC-SPACE-001'], ['x'.repeat(129), 'POC-SPACE-001'],
    ['x\ny', 'POC-SPACE-001'], ['x\u0000y', 'POC-SPACE-001'], ['x\u0085y', 'POC-SPACE-001'], ['\ud800', 'POC-SPACE-001'],
    ['POC-OK', 123], ['POC-OK', null], ['POC-OK', []], ['POC-OK', {}],
    ['POC-OK', ''], ['POC-OK', '   '], ['POC-OK', 'x'.repeat(65)],
    ['POC-OK', 'x\ny'], ['POC-OK', 'x\u0000y'], ['POC-OK', 'x\u0085y'], ['POC-OK', '\ud800'],
  ]) {
    assert.equal(gas.lookup(reservation, space).error.code, 'INVALID_INPUT');
  }
  assert.equal(gas.calls.length, 0);
});

test('both inputs reach the API encoded without a reservation site parameter', () => {
  const gas = createGas();
  assert.equal(gas.lookup('x'.repeat(128), 'x'.repeat(64)).ok, true);
  assert.equal(gas.lookup(' 予約 & space_id=other/#?+ ', ' 空間 & reservation_id=other/#?+ ').ok, true);
  const url = new URL(gas.calls.at(-1).url);
  assert.equal(url.origin + url.pathname, API_URL);
  assert.deepEqual([...url.searchParams.keys()], ['reservation_id', 'space_id']);
  assert.equal(url.searchParams.get('reservation_id'), '予約 & space_id=other/#?+');
  assert.equal(url.searchParams.get('space_id'), '空間 & reservation_id=other/#?+');
});

test('unconfigured deployment and real mode are closed by default', () => {
  for (const options of [
    { approveMock: false },
    { properties: { LOOKUP_API_URL: '' } },
    { properties: { LOOKUP_API_MODE: 'real' } },
    { properties: { LOOKUP_API_MODE: 'unknown' } },
  ]) {
    const gas = createGas(options);
    assert.equal(gas.lookup().error.code, 'CONFIG_ERROR');
    assert.equal(gas.calls.length, 0);
  }
  const approved = createGas({ properties: { LOOKUP_API_MODE: 'real' }, approveReal: true });
  assert.equal(approved.lookup().ok, true);
});

test('URL variants and arbitrary destinations are rejected', () => {
  for (const url of [
    API_URL.replace('https:', 'http:'), API_URL + '?x=1', API_URL + '#fragment', API_URL + '/',
    API_URL.replace('example.workers.dev', 'example.workers.dev.evil.test'),
    API_URL.replace('https://', 'https://user:pass@'), 'https://127.0.0.1/api/v1/public/keybox_pins/lookup',
    'https://evil.example.test/api/v1/public/keybox_pins/lookup',
  ]) {
    const gas = createGas({ properties: { LOOKUP_API_URL: url } });
    assert.equal(gas.lookup().error.code, 'CONFIG_ERROR');
    assert.equal(gas.calls.length, 0);
  }
});

test('fetch options prevent redirects and never read or send a legacy API token', () => {
  const gas = createGas({ properties: { KAIGIWEB_API_TOKEN: 'fictional-test-token' } });
  gas.context.PropertiesService.getScriptProperties = () => ({
    getProperty(key) {
      assert.notEqual(key, 'KAIGIWEB_API_TOKEN');
      return gas.settings[key] ?? null;
    },
  });
  const result = gas.lookup();
  assert.equal(result.ok, true);
  assert.deepEqual(gas.calls[0].options, {
    method: 'get', headers: { Accept: 'application/json' },
    muteHttpExceptions: true, followRedirects: false, validateHttpsCertificates: true,
  });
  assert.equal(JSON.stringify(result).includes('fictional-test-token'), false);
  const anonymous = createGas();
  anonymous.lookup();
  assert.deepEqual(anonymous.calls[0].options.headers, { Accept: 'application/json' });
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
  const gas = createGas({ properties: { KAIGIWEB_API_TOKEN: 'private-test-token' } });
  gas.doGet();
  assert.equal(gas.html.fileName, 'Index');
  assert.equal(gas.html.frameMode, null);
  assert.deepEqual(gas.html.meta, [['viewport', 'width=device-width, initial-scale=1']]);
  assert.equal(gas.calls.length, 0);
  assert.doesNotMatch(JSON.stringify(gas.html), /private-test-token|workers\.dev|POC-OK|POC-SPACE/);
  const embedded = createGas({ properties: { ALLOW_IFRAME_EMBEDDING: 'true' } });
  embedded.doGet();
  assert.equal(embedded.html.frameMode, 'ALLOWALL');
  const uppercase = createGas({ properties: { ALLOW_IFRAME_EMBEDDING: 'TRUE' } });
  uppercase.doGet();
  assert.equal(uppercase.html.frameMode, null);
});

test('the API decides reservation-space matches and mismatches return the same generic 404', async () => {
  const errors = [];
  for (const [reservation, space] of [
    ['POC-OK', 'POC-SPACE-002'], ['POC-OK-2', 'POC-SPACE-001'],
    ['POC-OK', 'UNKNOWN-SPACE'], ['UNKNOWN-RESERVATION', 'POC-SPACE-001'],
  ]) {
    const url = new URL(API_URL);
    url.searchParams.set('reservation_id', reservation);
    url.searchParams.set('space_id', space);
    const reply = worker.fetch(new Request(url));
    assert.equal(reply.status, 404);
    const body = await reply.text();
    const gas = createGas({ fetch: requestUrl => {
      assert.equal(requestUrl, url.href);
      return response(reply.status, body, true);
    } });
    errors.push(gas.lookup(reservation, space));
    assert.equal(gas.calls.length, 1);
  }
  for (const error of errors) {
    assert.equal(error.error.code, 'NOT_FOUND');
    assert.deepEqual(error, errors[0]);
  }
});

test('local Worker contract is accepted by GAS relay; this is not external HTTPS or GAS E2E', async () => {
  for (const [reservation, space, expected] of [
    ['POC-OK', 'POC-SPACE-001', true], ['POC-OK-2', 'POC-SPACE-002', true],
    ['POC-NOT-FOUND', 'POC-SPACE-001', 'NOT_FOUND'], ['POC-RATE-LIMIT', 'POC-SPACE-001', 'RATE_LIMITED'],
    ['POC-SERVER-ERROR', 'POC-SPACE-001', 'UPSTREAM_ERROR'], ['POC-INVALID-JSON', 'POC-SPACE-001', 'UPSTREAM_ERROR'],
    ['POC-INVALID-DATA', 'POC-SPACE-001', 'UPSTREAM_ERROR'],
  ]) {
    const url = new URL(API_URL);
    url.searchParams.set('reservation_id', reservation);
    url.searchParams.set('space_id', space);
    const reply = worker.fetch(new Request(url));
    const body = await reply.text();
    const gas = createGas({ fetch: requestUrl => {
      assert.equal(requestUrl, url.href);
      return response(reply.status, body, true);
    } });
    const result = gas.lookup(reservation, space);
    assert.equal(result.ok ? result.ok : result.error.code, expected);
    if (result.ok) {
      assert.equal(result.data.current_pin.pin, reservation === 'POC-OK' ? '0123' : '0099');
      assert.ok(result.data.previous_pins.length <= 2);
    }
  }
});
