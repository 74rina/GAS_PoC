import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../mock/worker.js';

const API_URL = 'https://mock.example.test/api/v1/public/keybox_pins/lookup';

function request(reservationId = 'POC-OK', spaceId = 'POC-SPACE-001') {
  const url = new URL(API_URL);
  url.searchParams.set('reservation_id', reservationId);
  url.searchParams.set('space_id', spaceId);
  return worker.fetch(new Request(url));
}

test('fictional matching pairs return independent rooms and preserve leading-zero PINs', async () => {
  const response = request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const data = await response.json();
  assert.equal(data.space_name, 'PoC用会議室（架空）');
  assert.deepEqual(data.current_pin, { pin: '0123', valid_from: '2026-12-01' });
  assert.equal(data.previous_pins.length, 3);
  assert.equal(data.previous_pins[0].pin, '0456');
  const otherResponse = request('POC-OK-2', 'POC-SPACE-002');
  assert.equal(otherResponse.status, 200);
  const other = await otherResponse.json();
  assert.equal(other.space_name, 'PoC用会議室2（架空）');
  assert.deepEqual(other.current_pin, { pin: '0099', valid_from: '2026-12-01' });
  assert.deepEqual(other.previous_pins, []);
  assert.equal(request(' POC-OK ', ' POC-SPACE-001 ').status, 200);
});

test('crossed pairs, unknown spaces and unavailable reservations all return the same 404', async () => {
  for (const [reservationId, spaceId] of [
    ['POC-OK', 'POC-SPACE-002'],
    ['POC-OK-2', 'POC-SPACE-001'],
    ['POC-OK', 'UNKNOWN-SPACE'],
    ['POC-NOT-FOUND', 'POC-SPACE-001'],
    ['UNKNOWN-RESERVATION', 'POC-SPACE-001'],
    ['UNKNOWN-RESERVATION', 'UNKNOWN-SPACE'],
    ['POC-RATE-LIMIT', 'POC-SPACE-002'],
    ['POC-SERVER-ERROR', 'POC-SPACE-002'],
    ['POC-INVALID-JSON', 'POC-SPACE-002'],
    ['POC-INVALID-DATA', 'POC-SPACE-002'],
  ]) {
    const response = request(reservationId, spaceId);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: { code: 'NOT_FOUND' } });
  }
});

test('missing, empty, raw-oversized and control-character identifiers return 422', () => {
  for (const value of ['', '   ', 'x'.repeat(129), ' '.repeat(123) + 'POC-OK ', 'bad\u0000value', '\tPOC-OK', 'POC-OK\n', 'bad\u007fvalue', 'bad\u0085value']) {
    assert.equal(request(value).status, 422);
  }
  for (const value of ['', '   ', 'x'.repeat(65), ' '.repeat(51) + 'POC-SPACE-001  ', 'bad\u0000value', '\tPOC-SPACE-001', 'POC-SPACE-001\n', 'bad\u007fvalue', 'bad\u0085value']) {
    assert.equal(request('POC-OK', value).status, 422);
  }
  assert.equal(worker.fetch(new Request(API_URL)).status, 422);
  assert.equal(worker.fetch(new Request(`${API_URL}?reservation_id=POC-OK`)).status, 422);
  assert.equal(worker.fetch(new Request(`${API_URL}?space_id=POC-SPACE-001`)).status, 422);
  assert.equal(request('x'.repeat(128), 'x'.repeat(64)).status, 404);
});

test('repeated identifiers and legacy reservation-site query keys are rejected', () => {
  for (const query of [
    'reservation_id=POC-OK&reservation_id=POC-OK-2&space_id=POC-SPACE-001',
    'reservation_id=POC-OK&space_id=POC-SPACE-001&space_id=POC-SPACE-002',
    'site_id=unused&reservation_id_at_site=POC-OK',
    'reservation_id=POC-OK&space_id=POC-SPACE-001&site_id=unused',
    'reservation_id=POC-OK&space_id=POC-SPACE-001&reservation_id_at_site=unused',
  ]) {
    assert.equal(worker.fetch(new Request(`${API_URL}?${query}`)).status, 422);
  }
});

test('every non-success response prevents caching and MIME guessing', () => {
  for (const response of [
    request('POC-NOT-FOUND'),
    request(''),
    request('POC-RATE-LIMIT'),
    request('POC-SERVER-ERROR'),
    request('POC-INVALID-JSON'),
    request('POC-INVALID-DATA'),
  ]) {
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('429 and 500 scenarios have stable status codes for their matching space', async () => {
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
