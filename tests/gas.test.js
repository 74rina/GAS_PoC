import assert from 'node:assert/strict';
import test from 'node:test';
import { API_URL, createGas } from './gas-harness.js';

// TODO: 自社リポジトリの結合テストで、先頭に0がある予約番号と現在・過去の暗証番号をモックDBに登録する。
// 登録したテストデータはテスト終了時に削除する。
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

// TODO: 検証用GASの許可リストとLOOKUP_API_URLに実APIの検証用URLを設定する。
// 実際のPOSTの内容と、モックDBに登録した暗証番号・有効開始日に対応する応答を確認する。
test('GASが許可済みURLにサイトIDと先頭の0を保持した予約番号をJSONでPOSTする', () => {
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

test('GASが現在の暗証番号と、最大2件の直前の暗証番号を、それぞれ有効開始日とともに返す', () => {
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
    }, `APIが返した直前の暗証番号が${previousPins.length}件の場合`);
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

test('必須項目が省略・未入力・空白のみの場合はGASからAPIへの通信が発生しない', () => {
  assertRejectedInputs([
    ['両方の引数を省略', []],
    ['予約番号を省略', [undefined, spaceId]],
    ['スペースIDを省略', [reservationId]],
    ['予約番号が空文字', ['', spaceId]],
    ['スペースIDが空文字', [reservationId, '']],
    ['予約番号が空白のみ', ['   ', spaceId]],
    ['スペースIDが空白のみ', [reservationId, '   ']],
  ]);
});

test('形式が不正または最大長を超える入力をGASがAPIへの通信前に拒否する', () => {
  assertRejectedInputs([
    ['予約番号が数値型', [123456, spaceId]],
    ['予約番号に制御文字が含まれる', ['AB\u0000CD', spaceId]],
    ['予約番号に孤立したサロゲートが含まれる', ['AB\ud800CD', spaceId]],
    ['予約番号が128文字を超える', ['A'.repeat(129), spaceId]],
    ['スペースIDが数値型', [reservationId, 1]],
    ['スペースIDに英字が含まれる', [reservationId, '1a']],
    ['スペースIDが小数表記', [reservationId, '1.5']],
    ['スペースIDが指数表記', [reservationId, '1e2']],
    ['スペースIDが安全に扱える整数の範囲を超える', [reservationId, '9007199254740992']],
    ['スペースIDが64文字を超える', [reservationId, '0'.repeat(64) + '1']],
  ]);
});

// TODO: 検証用APIで予約未登録、入力エラー、レート制限、サーバーエラーを再現する。
// GASが各HTTPステータスに対応するエラーコードを返すことを確認する。
for (const [status, code, message] of [
  [404, 'NOT_FOUND', '予約情報を確認できませんでした。入力内容やご案内の確認可能時間をご確認ください。'],
  [422, 'INVALID_INPUT', invalidInputMessage],
  [429, 'RATE_LIMITED', '確認が集中しています。しばらく時間をおいてからお試しください。'],
  [500, 'UPSTREAM_ERROR', '確認サービスでエラーが発生しました。時間をおいてからお試しください。'],
]) {
  test(`GASがHTTP ${status}に対してエラーコード ${code} を返す`, () => {
    const gas = createGas(() => apiResponse(status, { message: 'Internal API error details' }));

    assert.deepEqual(gas.lookup(reservationId, spaceId), {
      ok: false,
      error: { code, message },
    });
    assert.equal(gas.requests.length, 1);
  });
}

// TODO: 実APIとの通信が成功・失敗したときの検証用GASのログを取得する。
// 予約番号・暗証番号・認証情報が出力されていないことを確認する。
test('GASが予約番号・暗証番号・認証情報をログに出力しない', () => {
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
    ['正常な応答', () => apiResponse(200, body)],
    ['HTTPエラー応答', () => apiResponse(500, body)],
    ['通信時の例外', () => { throw new Error(sensitiveValues.join(' ')); }],
  ];

  for (const [description, fetchResponse] of cases) {
    const gas = createGas(fetchResponse);

    gas.lookup(reservationId, spaceId);

    assert.equal(gas.requests.length, 1, description);
    for (const value of sensitiveValues) {
      assert.ok(gas.logs.every(log => !log.includes(value)), `${description}の場合に機密情報がログに出力された`);
    }
  }
});
