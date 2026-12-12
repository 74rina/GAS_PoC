import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { MOCK_SITE_IDS } from '../mock/worker.js';

const API_URL = 'https://mock.example.test/api/v1/public/keybox_pins/lookup';

function request(reservationId = 'POC-OK', siteId = '1') {
  const url = new URL(API_URL);
  url.searchParams.set('site_id', siteId);
  url.searchParams.set('reservation_id_at_site', reservationId);
  return worker.fetch(new Request(url));
}

test('mock success uses fictional data, preserves leading zeros and provides history for relay truncation', async () => {
  const response = request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const data = await response.json();
  assert.equal(data.space_name, 'PoC用会議室（架空）');
  assert.deepEqual(data.current_pin, { pin: '0123', valid_from: '2026-12-01' });
  assert.equal(data.previous_pins.length, 3);
  assert.equal(data.previous_pins[0].pin, '0456');
});

test('all allowed sites include Fureai and RoomKiosk and exclude Google Calendar', () => {
  assert.deepEqual(MOCK_SITE_IDS, ['1', '3', '11', '12', '13']);
  for (const siteId of MOCK_SITE_IDS) assert.equal(request('POC-OK', siteId).status, 200);
  assert.equal(request('POC-OK', '2').status, 422);
});

test('missing, empty, oversized, control-character and unsupported inputs return 422', () => {
  for (const value of ['', ' '.repeat(3), 'x'.repeat(129), 'bad\u0000value']) {
    assert.equal(request(value).status, 422);
  }
  assert.equal(request('POC-OK', '999').status, 422);
  assert.equal(worker.fetch(new Request(API_URL)).status, 422);
  assert.equal(worker.fetch(new Request(`${API_URL}?site_id=1`)).status, 422);
  assert.equal(
    worker.fetch(new Request(`${API_URL}?reservation_id_at_site=POC-OK`)).status,
    422,
  );
});

test('repeated query parameters are rejected instead of choosing an ambiguous value', () => {
  assert.equal(
    worker.fetch(new Request(`${API_URL}?site_id=1&site_id=3&reservation_id_at_site=POC-OK`)).status,
    422,
  );
  assert.equal(
    worker.fetch(new Request(`${API_URL}?site_id=1&reservation_id_at_site=POC-OK&reservation_id_at_site=POC-NOT-FOUND`)).status,
    422,
  );
});

test('404 never exposes whether a reservation exists or why it is unavailable', async () => {
  const explicit = request('POC-NOT-FOUND');
  const unknown = request('UNKNOWN-FICTIONAL-ID');
  assert.equal(explicit.status, 404);
  assert.equal(unknown.status, 404);
  assert.deepEqual(await explicit.json(), { error: { code: 'NOT_FOUND' } });
  assert.deepEqual(await unknown.json(), { error: { code: 'NOT_FOUND' } });
});

test('429 and 500 scenarios have stable status codes', async () => {
  const throttled = request('POC-RATE-LIMIT');
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('retry-after'), '60');
  assert.deepEqual(await throttled.json(), { error: { code: 'RATE_LIMITED' } });
  const failed = request('POC-SERVER-ERROR');
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: { code: 'INTERNAL_ERROR' } });
});

test('invalid JSON and invalid PIN shape can be tested independently', async () => {
  const malformed = request('POC-INVALID-JSON');
  assert.equal(malformed.status, 200);
  await assert.rejects(malformed.json(), SyntaxError);
  const badShape = request('POC-INVALID-DATA');
  assert.equal(badShape.status, 200);
  assert.equal(typeof (await badShape.json()).current_pin.pin, 'number');
});

test('other paths and unsupported methods do not run a lookup', () => {
  assert.equal(worker.fetch(new Request('https://mock.example.test/')).status, 404);
  const response = worker.fetch(new Request(API_URL, { method: 'POST' }));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
});
