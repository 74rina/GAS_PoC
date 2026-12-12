/**
 * Google Sites用キーボックス確認PoC。秘密値・予約番号・PINはログに残さない。
 * 公開関数は doGet と lookupPins のみ。補助関数は末尾 _ で非公開にする。
 */
const RESERVATION_SITES_ = Object.freeze([
  { id: '1', label: 'ふれあい貸し会議室専用予約サイト' },
  { id: '3', label: 'RoomKiosk' },
  { id: '11', label: 'Spacee' },
  { id: '12', label: 'スペースマーケット' },
  { id: '13', label: 'インスタベース' }
]);

// 承認した接続先を完全一致で登録する。初期状態は未設定のため通信しない。
// 例: mock: ['https://keybox-pins-poc.YOUR_SUBDOMAIN.workers.dev/api/v1/public/keybox_pins/lookup']
// 実APIは契約確認と接続承認を得てから real に追加する。
const APPROVED_LOOKUP_URLS_ = Object.freeze({
  mock: Object.freeze([]),
  real: Object.freeze([])
});

const LOOKUP_MESSAGES_ = Object.freeze({
  INVALID_INPUT: '予約サイトと予約番号を確認してください。',
  NOT_FOUND: '予約情報を確認できませんでした。入力内容やご案内の確認可能時間をご確認ください。',
  RATE_LIMITED: '確認が集中しています。しばらく時間をおいてからお試しください。',
  CONFIG_ERROR: '現在、確認サービスを利用できません。管理者にお問い合わせください。',
  NETWORK_ERROR: '通信できませんでした。時間をおいてからもう一度お試しください。',
  UPSTREAM_ERROR: '確認サービスでエラーが発生しました。時間をおいてからお試しください。'
});

function doGet() {
  const template = HtmlService.createTemplateFromFile('Index');
  // force-printするJSONにHTMLの閉じタグを混入させない。秘密設定は渡さない。
  template.siteOptionsJson = JSON.stringify(RESERVATION_SITES_)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const output = template.evaluate()
    .setTitle('キーボックスの暗証番号を確認')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');

  // まず標準設定でSites埋め込みを確認し、必要な場合のみ明示的に有効化する。
  if (PropertiesService.getScriptProperties().getProperty('ALLOW_IFRAME_EMBEDDING') === 'true') {
    output.setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return output;
}

/** クライアントから呼び出す唯一のAPI中継。任意URLや認証情報は受け取らない。 */
function lookupPins(siteId, reservationId) {
  const input = validateInput_(siteId, reservationId);
  if (!input) return lookupError_('INVALID_INPUT');

  let config;
  try {
    config = getLookupConfig_();
  } catch (_) {
    return lookupError_('CONFIG_ERROR');
  }
  if (!config) return lookupError_('CONFIG_ERROR');

  const url = config.url + '?site_id=' + encodeURIComponent(input.siteId)
    + '&reservation_id_at_site=' + encodeURIComponent(input.reservationId);
  const headers = { Accept: 'application/json' };
  if (config.token) headers.Authorization = 'Bearer ' + config.token;

  let response;
  try {
    response = UrlFetchApp.fetch(url, {
      method: 'get',
      headers: headers,
      muteHttpExceptions: true,
      followRedirects: false,
      validateHttpsCertificates: true
    });
  } catch (_) {
    // 例外メッセージにはURL・予約番号などが含まれ得るため返却・記録しない。
    return lookupError_('NETWORK_ERROR');
  }

  try {
    const status = response.getResponseCode();
    if (status === 404) return lookupError_('NOT_FOUND');
    if (status === 422) return lookupError_('INVALID_INPUT');
    if (status === 429) return lookupError_('RATE_LIMITED');
    // リダイレクト、認証エラー、その他のステータスも利用者へ詳細を漏らさない。
    if (status !== 200) return lookupError_('UPSTREAM_ERROR');

    const body = response.getContentText();
    if (typeof body !== 'string' || body.length > 65536) return lookupError_('UPSTREAM_ERROR');
    const data = sanitizeLookupResponse_(JSON.parse(body));
    return data ? { ok: true, data: data } : lookupError_('UPSTREAM_ERROR');
  } catch (_) {
    return lookupError_('UPSTREAM_ERROR');
  }
}

function validateInput_(siteId, reservationId) {
  if (typeof siteId !== 'string' || typeof reservationId !== 'string') return null;
  if (siteId.length > 32 || reservationId.length > 128) return null;
  const site = siteId.trim();
  const reservation = reservationId.trim();
  if (!RESERVATION_SITES_.some(function (item) { return item.id === site; })) return null;
  if (!reservation || /[\u0000-\u001f\u007f-\u009f]/.test(reservation)) return null;
  // 不正なサロゲートでencodeURIComponentが例外になる入力も事前に除く。
  try {
    encodeURIComponent(reservation);
  } catch (_) {
    return null;
  }
  return { siteId: site, reservationId: reservation };
}

function getLookupConfig_() {
  const props = PropertiesService.getScriptProperties();
  const mode = props.getProperty('LOOKUP_API_MODE') || 'mock';
  if (mode !== 'mock' && mode !== 'real') return null;
  const url = props.getProperty('LOOKUP_API_URL');
  // 完全一致の許可リストに加え、認証情報、クエリ、フラグメント、非HTTPSを拒否する。
  if (typeof url !== 'string'
      || !/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\/api\/v1\/public\/keybox_pins\/lookup$/.test(url)
      || APPROVED_LOOKUP_URLS_[mode].indexOf(url) === -1) return null;
  const token = props.getProperty('KAIGIWEB_API_TOKEN') || '';
  // Bearerは検証候補。新APIの正式な認証仕様は接続時に照合する。
  if (typeof token !== 'string' || token.length > 4096 || /[\s\u0000-\u001f\u007f-\u009f]/.test(token)) return null;
  return { url: url, token: token };
}

function sanitizeLookupResponse_(body) {
  if (!isRecord_(body) || typeof body.space_name !== 'string') return null;
  const name = body.space_name.trim();
  if (!name || name.length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return null;
  const current = sanitizePin_(body.current_pin);
  if (!current || !Array.isArray(body.previous_pins) || body.previous_pins.length > 100) return null;
  const previous = body.previous_pins.map(sanitizePin_);
  if (previous.some(function (pin) { return pin === null; })) return null;
  // APIの新しい順を保持。返却キーを限定し、氏名・連絡先等の追加フィールドを捨てる。
  return { space_name: name, current_pin: current, previous_pins: previous.slice(0, 2) };
}

function sanitizePin_(value) {
  if (!isRecord_(value) || typeof value.pin !== 'string' || !/^[0-9]{1,16}$/.test(value.pin)) return null;
  if (typeof value.valid_from !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.valid_from)) return null;
  const date = new Date(value.valid_from + 'T00:00:00Z');
  if (isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value.valid_from) return null;
  return { pin: value.pin, valid_from: value.valid_from };
}

function isRecord_(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function lookupError_(code) {
  return { ok: false, error: { code: code, message: LOOKUP_MESSAGES_[code] } };
}
