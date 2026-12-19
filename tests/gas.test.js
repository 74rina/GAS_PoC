import assert from 'node:assert/strict';
import test from 'node:test';
import { API_URL, createGas } from './gas-harness.js';

const reservationId = '00123456';
const spaceId = '1';
const currentPin = { pin: '0123', valid_from: '2028-02-29' };
const latestPreviousPin = { pin: '0456', valid_from: '2028-02-01' };
const secondPreviousPin = { pin: '0789', valid_from: '2028-01-01' };
const olderPin = { pin: '0098', valid_from: '2027-12-01' };
const successfulBody = {
  space_name: '会議室A',
  current_pin: currentPin,
  previous_pins: [latestPreviousPin, secondPreviousPin, olderPin],
};
const invalidInputMessage = '予約番号とスペースIDを確認してください。';

function apiResponse(status, body) {
  return {
    getResponseCode: () => status,
    getContentText: () => JSON.stringify(body),
  };
}

test('GAS posts the site ID and leading-zero reservation number as JSON to the approved URL', () => {
  const gas = createGas(() => apiResponse(200, successfulBody));

  assert.equal(gas.lookup(reservationId, '001').ok, true);
  assert.equal(gas.requests.length, 1);

  const [{ url, options }] = gas.requests;
  assert.equal(url, API_URL);
  assert.equal(options.method, 'post');
  assert.equal(options.contentType, 'application/json');
  assert.equal(options.headers.Accept, 'application/json');
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(options.payload), {
    site_id: 1,
    reservation_id_at_site: '00123456',
  });
});

test('GAS returns the current PIN and at most the two latest previous PINs with their dates', () => {
  const cases = [
    [[], []],
    [[latestPreviousPin], [latestPreviousPin]],
    [[latestPreviousPin, secondPreviousPin], [latestPreviousPin, secondPreviousPin]],
    [successfulBody.previous_pins, [latestPreviousPin, secondPreviousPin]],
  ];

  for (const [previousPins, expectedPreviousPins] of cases) {
    const body = { ...successfulBody, previous_pins: previousPins };
    const gas = createGas(() => apiResponse(200, body));

    assert.deepEqual(gas.lookup(reservationId, spaceId), {
      ok: true,
      data: {
        space_name: '会議室A',
        current_pin: currentPin,
        previous_pins: expectedPreviousPins,
      },
    }, `API returned ${previousPins.length} previous PINs`);
  }
});

function assertRejectedInputs(cases) {
  const gas = createGas();

  for (const [description, args] of cases) {
    assert.deepEqual(gas.lookup(...args), {
      ok: false,
      error: { code: 'INVALID_INPUT', message: invalidInputMessage },
    }, description);
    assert.equal(gas.requests.length, 0, description);
  }
}

test('GAS does not fetch when a required input is omitted, empty, or blank', () => {
  assertRejectedInputs([
    ['both arguments omitted', []],
    ['reservation number omitted', [undefined, spaceId]],
    ['space ID omitted', [reservationId]],
    ['empty reservation number', ['', spaceId]],
    ['empty space ID', [reservationId, '']],
    ['blank reservation number', ['   ', spaceId]],
    ['blank space ID', [reservationId, '   ']],
  ]);
});

test('GAS rejects incorrectly formatted or overlength inputs before fetching', () => {
  assertRejectedInputs([
    ['numeric reservation number', [123456, spaceId]],
    ['reservation number with a control character', ['AB\u0000CD', spaceId]],
    ['reservation number with an invalid Unicode character', ['AB\ud800CD', spaceId]],
    ['reservation number longer than 128 characters', ['A'.repeat(129), spaceId]],
    ['numeric space ID argument', [reservationId, 1]],
    ['space ID containing letters', [reservationId, '1a']],
    ['fractional space ID', [reservationId, '1.5']],
    ['space ID in scientific notation', [reservationId, '1e2']],
    ['space ID outside the safe integer range', [reservationId, '9007199254740992']],
    ['space ID longer than 64 characters', [reservationId, '0'.repeat(64) + '1']],
  ]);
});

for (const [status, code, message] of [
  [404, 'NOT_FOUND', '予約情報を確認できませんでした。入力内容やご案内の確認可能時間をご確認ください。'],
  [422, 'INVALID_INPUT', invalidInputMessage],
  [429, 'RATE_LIMITED', '確認が集中しています。しばらく時間をおいてからお試しください。'],
  [500, 'UPSTREAM_ERROR', '確認サービスでエラーが発生しました。時間をおいてからお試しください。'],
]) {
  test(`GAS maps HTTP ${status} to ${code}`, () => {
    const gas = createGas(() => apiResponse(status, { message: 'Internal API error details' }));

    assert.deepEqual(gas.lookup(reservationId, spaceId), {
      ok: false,
      error: { code, message },
    });
    assert.equal(gas.requests.length, 1);
  });
}

test('GAS keeps reservation numbers, PINs, and credentials out of logs', () => {
  const token = 'test-auth-token-4c093be9';
  const body = { ...successfulBody, access_token: token };
  const sensitiveValues = [
    reservationId,
    currentPin.pin,
    latestPreviousPin.pin,
    secondPreviousPin.pin,
    olderPin.pin,
    token,
  ];
  const cases = [
    ['successful response', () => apiResponse(200, body)],
    ['HTTP error response', () => apiResponse(500, body)],
    ['fetch exception', () => { throw new Error(sensitiveValues.join(' ')); }],
  ];

  for (const [description, fetchResponse] of cases) {
    const gas = createGas(fetchResponse);

    gas.lookup(reservationId, spaceId);

    assert.equal(gas.requests.length, 1, description);
    for (const value of sensitiveValues) {
      assert.ok(gas.logs.every(log => !log.includes(value)), `${description} logged sensitive information`);
    }
  }
});
