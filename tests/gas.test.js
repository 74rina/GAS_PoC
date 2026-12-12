import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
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

test('input types, site allowlist, lengths, controls and malformed Unicode fail before fetch', () => {
  const gas = createGas();
  for (const [site, reservation] of [
    [1, 'POC-OK'], [null, 'POC-OK'], [{}, 'POC-OK'], ['2', 'POC-OK'], ['999', 'POC-OK'],
    ['x'.repeat(33), 'POC-OK'], ['1', 123], ['1', null], ['1', []], ['1', {}],
    ['1', ''], ['1', '   '], ['1', 'x'.repeat(129)], ['1', 'x\ny'], ['1', 'x\u0000y'],
    ['1', 'x\u0085y'], ['1', '\ud800'],
  ]) {
    assert.equal(gas.lookup(site, reservation).error.code, 'INVALID_INPUT');
  }
  assert.equal(gas.calls.length, 0);
});

test('confirmed sites and boundary input pass; query values are encoded without injection', () => {
  const gas = createGas();
  for (const site of ['1', '3', '11', '12', '13']) assert.equal(gas.lookup(site).ok, true);
  assert.equal(gas.lookup('1', 'x'.repeat(128)).ok, true);
  assert.equal(gas.lookup(' 1 ', ' 予約 & site_id=2/#?+ ').ok, true);
  const url = new URL(gas.calls.at(-1).url);
  assert.equal(url.origin + url.pathname, API_URL);
  assert.deepEqual([...url.searchParams.keys()], ['site_id', 'reservation_id_at_site']);
  assert.equal(url.searchParams.get('site_id'), '1');
  assert.equal(url.searchParams.get('reservation_id_at_site'), '予約 & site_id=2/#?+');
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

test('URL variants, arbitrary destinations and header injection are rejected', () => {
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
  for (const token of ['secret\r\nX-Test: evil', 'secret value', 'x'.repeat(4097)]) {
    const gas = createGas({ properties: { KAIGIWEB_API_TOKEN: token } });
    assert.equal(gas.lookup().error.code, 'CONFIG_ERROR');
    assert.equal(gas.calls.length, 0);
  }
});

test('fetch options prevent redirects and send optional system token only to API', () => {
  const gas = createGas({ properties: { KAIGIWEB_API_TOKEN: 'fictional-test-token' } });
  const result = gas.lookup();
  assert.deepEqual(gas.calls[0].options, {
    method: 'get', headers: { Accept: 'application/json', Authorization: 'Bearer fictional-test-token' },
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

test('doGet exposes only site choices and uses default framing unless explicitly enabled', () => {
  const gas = createGas({ properties: { KAIGIWEB_API_TOKEN: 'private-test-token' } });
  gas.doGet();
  assert.equal(gas.html.templateName, 'Index');
  assert.equal(gas.html.frameMode, null);
  assert.deepEqual(gas.html.meta, [['viewport', 'width=device-width, initial-scale=1']]);
  const sites = JSON.parse(gas.template.siteOptionsJson);
  assert.deepEqual(sites.map(site => site.id), ['1', '3', '11', '12', '13']);
  assert.doesNotMatch(gas.template.siteOptionsJson, /private-test-token|workers\.dev/);
  const embedded = createGas({ properties: { ALLOW_IFRAME_EMBEDDING: 'true' } });
  embedded.doGet();
  assert.equal(embedded.html.frameMode, 'ALLOWALL');
  const uppercase = createGas({ properties: { ALLOW_IFRAME_EMBEDDING: 'TRUE' } });
  uppercase.doGet();
  assert.equal(uppercase.html.frameMode, null);
});

test('bootstrap JSON escapes markup even if a label is edited later', () => {
  const gas = createGas();
  vm.runInContext(`RESERVATION_SITES_[0].label = '</script><script>alert(1)</script>&\\u2028\\u2029';`, gas.context);
  gas.doGet();
  assert.doesNotMatch(gas.template.siteOptionsJson, /<|>|&|\u2028|\u2029/);
  assert.equal(JSON.parse(gas.template.siteOptionsJson)[0].label, '</script><script>alert(1)</script>&\u2028\u2029');
});

test('local Worker contract is accepted by GAS relay; this is not external HTTPS or GAS E2E', async () => {
  for (const [reservation, expected] of [
    ['POC-OK', true], ['POC-NOT-FOUND', 'NOT_FOUND'], ['POC-RATE-LIMIT', 'RATE_LIMITED'],
    ['POC-SERVER-ERROR', 'UPSTREAM_ERROR'], ['POC-INVALID-JSON', 'UPSTREAM_ERROR'], ['POC-INVALID-DATA', 'UPSTREAM_ERROR'],
  ]) {
    const url = new URL(API_URL);
    url.searchParams.set('site_id', '1');
    url.searchParams.set('reservation_id_at_site', reservation);
    const reply = worker.fetch(new Request(url));
    const body = await reply.text();
    const gas = createGas({ fetch: requestUrl => {
      assert.equal(requestUrl, url.href);
      return response(reply.status, body, true);
    } });
    const result = gas.lookup('1', reservation);
    assert.equal(result.ok ? result.ok : result.error.code, expected);
    if (result.ok) assert.equal(result.data.previous_pins.length, 2);
  }
});
