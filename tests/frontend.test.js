import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';

const html = readFileSync(new URL('../src/Index.html', import.meta.url), 'utf8');
const [, source] = html.match(/<script>([\s\S]*?)<\/script>/);
const script = new Script(source, { filename: 'Index.html' });

class Element {
  value = '';
  textContent = '';
  disabled = false;
  children = [];
  classList = { toggle() {} };
  attributes = new Map();
  listeners = new Map();

  constructor(hidden = false) {
    this.hidden = hidden;
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  appendChild(element) {
    this.children.push(element);
  }

  replaceChildren() {
    this.children = [];
  }

  addEventListener(event, listener) {
    this.listeners.set(event, listener);
  }

  dispatch(event) {
    this.listeners.get(event)({ preventDefault() {} });
  }
}

// TODO: 自社リポジトリに、検証用GASをデプロイしてブラウザーから検索する結合テストを追加する。
// フォーム送信からGASを経由して、モックDBを参照する実APIまでリクエストが届くことを確認する。
function createPage() {
  const elements = Object.fromEntries(
    Array.from(html.matchAll(/<[\w-]+\b[^<>]*\sid="([^"]+)"[^<>]*>/g), ([tag, id]) => [
      id,
      new Element(/\shidden(?=[\s=>])/.test(tag)),
    ]),
  );
  const calls = [];
  let respond;
  const runner = {
    withSuccessHandler(handler) {
      respond = handler;
      return this;
    },
    withFailureHandler() {
      return this;
    },
    lookupPins(reservationId, spaceId) {
      calls.push({ reservationId, spaceId, respond });
    },
  };

  script.runInNewContext({
    document: {
      getElementById: id => elements[id],
      createElement: () => new Element(),
    },
    google: { script: { run: runner } },
  });

  function submit({ reservationId = '00123456', spaceId = '001' } = {}) {
    elements['reservation-id'].value = reservationId;
    elements['space-id'].value = spaceId;
    elements['lookup-form'].dispatch('submit');
  }

  return { elements, calls, submit };
}

// TODO: モックDBに検索用の予約と、先頭に0がある現在・直前の暗証番号、有効開始日を登録する。
// 登録済みの予約を画面から検索して、会議室名・暗証番号・有効開始日の表示と履歴の開閉を確認する。
const lookupResult = {
  space_name: '第一会議室',
  current_pin: { pin: '0123', valid_from: '2026-12-01' },
  previous_pins: [],
};

test('検索結果に会議室名、先頭の0を含む現在の暗証番号、有効開始日を表示する', () => {
  const { elements, calls, submit } = createPage();
  assert.equal(elements.result.hidden, true);
  submit({ reservationId: '00123456', spaceId: '001' });

  assert.equal(calls.length, 1);
  const { reservationId, spaceId, respond } = calls[0];
  assert.equal(reservationId, '00123456');
  assert.equal(spaceId, '001');

  respond({ ok: true, data: lookupResult });

  assert.equal(elements.result.hidden, false);
  assert.equal(elements['space-name'].textContent, '第一会議室');
  assert.equal(elements['current-pin'].textContent, '0123');
  assert.equal(elements['current-valid-from'].textContent, '有効開始日：2026-12-01');
  assert.equal(elements['previous-toggle'].hidden, true);
});

test('利用者の操作で直前の暗証番号を最大2件まで展開し、再度非表示にできる', () => {
  const { elements, calls, submit } = createPage();
  submit();
  calls[0].respond({
    ok: true,
    data: {
      ...lookupResult,
      previous_pins: [
        { pin: '0456', valid_from: '2026-11-01' },
        { pin: '0789', valid_from: '2026-10-01' },
        { pin: '0987', valid_from: '2026-09-01' },
      ],
    },
  });
  const toggle = elements['previous-toggle'];
  const section = elements['previous-pins'];
  const list = elements['previous-list'];

  assert.equal(toggle.hidden, false);
  assert.equal(toggle.attributes.get('aria-expanded'), 'false');
  assert.equal(section.hidden, true);
  assert.equal(list.children.length, 0);

  toggle.dispatch('click');

  assert.equal(section.hidden, false);
  assert.equal(toggle.attributes.get('aria-expanded'), 'true');
  assert.deepEqual(
    list.children.map(row => row.children.map(element => element.textContent)),
    [
      ['0456', '有効開始日：2026-11-01'],
      ['0789', '有効開始日：2026-10-01'],
    ],
  );

  toggle.dispatch('click');

  assert.equal(section.hidden, true);
  assert.equal(toggle.attributes.get('aria-expanded'), 'false');
  assert.equal(list.children.length, 0);
});

for (const { key, label, maxLength } of [
  { key: 'reservationId', label: '予約番号', maxLength: 128 },
  { key: 'spaceId', label: 'スペースID', maxLength: 64 },
]) {
  for (const [caseName, value] of [
    ['未入力', ''],
    ['空白のみ', '   '],
    ['制御文字を含む', '1\u00002'],
    ['不正なサロゲートを含む', '1\ud800'],
    ['最大長を超える', '1'.repeat(maxLength + 1)],
  ]) {
    test(`検索リクエストを送信しない（${label}が${caseName}）`, () => {
      const { elements, calls, submit } = createPage();
      submit({ [key]: value });

      assert.equal(calls.length, 0);
      assert.equal(elements.status.hidden, false);
      assert.equal(elements.status.textContent, '予約番号とスペースIDを確認してください。');
    });
  }
}

// TODO: 検証環境の実APIで404・422・429・500の応答を再現する。
// 画面に各エラーの案内が表示され、暗証番号が表示されないことを確認する。
for (const [status, code, message] of [
  [404, 'NOT_FOUND', '暗証番号を確認できませんでした。予約内容や確認できる時間をご確認ください。'],
  [422, 'INVALID_INPUT', '予約番号とスペースIDを確認してください。'],
  [429, 'RATE_LIMITED', '確認の回数が多くなっています。しばらく時間をおいて、もう一度お試しください。'],
  [500, 'UPSTREAM_ERROR', '現在、暗証番号を確認できません。時間をおいて、もう一度お試しください。'],
]) {
  test(`GASからHTTP ${status}に対応するエラーを受け取ると案内を表示する`, () => {
    const { elements, calls, submit } = createPage();
    submit();
    calls[0].respond({ ok: false, error: { code } });

    assert.equal(elements.result.hidden, true);
    assert.equal(elements.status.hidden, false);
    assert.equal(elements.status.attributes.get('role'), 'alert');
    assert.equal(elements.status.textContent, message);
  });
}
