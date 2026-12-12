# 会議室キーボックスPIN確認

Google Sitesに埋め込む。内部で Google Apps Script（GAS）を呼び出す。
予約サイトと予約番号を入力し、GASから外部APIへ問い合わせて暗証番号（PIN）を表示する。

## 背景

予約確定メッセージ上に、会議室のキーボックスPIN確認画面のURLを記載する。
このとき、独自のサイトURLを記載すると、そのURLがマスクされてしまう。
Google SitesのURLはマスクされないため、キーボックスPIN確認サイトはGoogle Sitesに埋め込むことにする。

## 構成

```text
利用者のブラウザ
  └─ 公開Google Sites
       └─ GAS Webアプリの /exec URL（埋め込み）
            ├─ Index.html：フォームと結果表示
            └─ google.script.run → lookupPins()
                 └─ UrlFetchApp → 承認済みHTTPS API
                                  ├─ PoC：Workersモック
                                  └─ 将来：kaigiweb
```

- 予約サイトの選択と予約番号の入力
- 会議室名、現在のPIN、有効開始日の表示（先頭の`0`を保持）
- 「開錠できない場合」を押したときだけ、直前のPINを最大2件表示
- 再検索・入力変更・エラー時のPIN消去、送信中の二重送信防止
- 404・422・429・500・通信失敗・不正JSONへの対応
- 本PoCでは、架空データだけを返すCloudflare WorkersのモックAPIを叩く。以下のモック予約番号に対応している。

| 予約番号                           | APIの応答                         | 画面での期待結果                               |
| ---------------------------------- | --------------------------------- | ---------------------------------------------- |
| `POC-OK`                           | 200・架空の会議室・現在PIN `0123` | 現在PINと開始日を表示（履歴3件）               |
| `POC-NOT-FOUND` または未定義の番号 | 404                               | 詳細な理由を区別しない案内                     |
| 空欄・不正なサイトID等             | 422                               | 入力確認の案内。画面/GASで先に拒否する場合あり |
| `POC-RATE-LIMIT`                   | 429                               | 時間をおいて再試行する案内                     |
| `POC-SERVER-ERROR`                 | 500                               | 一般的なエラー案内                             |
| `POC-INVALID-JSON`                 | 200・壊れたJSON                   | 一般的なエラー案内                             |
| `POC-INVALID-DATA`                 | 200・数値型PIN                    | 一般的なエラー案内                             |

### ファイル構成

| ファイル              | 役割                                                            |
| --------------------- | --------------------------------------------------------------- |
| `src/Code.gs`         | 画面配信、入力検証、固定APIへの中継、レスポンスの検証と絞り込み |
| `src/Index.html`      | 日本語のスマホ対応画面                                          |
| `src/appsscript.json` | V8・日本時間・外部通信スコープ・Webアプリ設定                   |
| `mock/worker.js`      | 架空データを返す外部APIの実装                                   |
| `mock/wrangler.jsonc` | Workersの設定。リクエストログのobservabilityは無効              |
| `tests/`              | GASサービスのスタブ、画面ロジック、モックの自動テスト           |
| `.clasp.json.example` | GASとの紐付け例。実際のIDは含めない                             |
| `.claspignore`        | GASへの転送を3ファイルに限定                                    |

# 起動方法

**Node.js 22.19.0以上** とnpmを入れる。
`@google/clasp`は`3.4.1`、Wranglerは`4.173.1`に固定した。

```bash
npm ci
npm test
```

モックをローカルHTTPサーバーで確認する場合：

```bash
npm run mock:dev -- --ip 127.0.0.1 --port 8787
```

別のターミナルで実行します。

```bash
curl --get 'http://127.0.0.1:8787/api/v1/public/keybox_pins/lookup' \
  --data-urlencode 'site_id=1' \
  --data-urlencode 'reservation_id_at_site=POC-OK'
```

外部HTTPS疎通を確認するには、次の手順でモックを公開します。

## モックAPIのデプロイ（任意）

この節以降はGoogleやCloudflareのアカウント操作・外部への変更を含みます。
実行する人が利用権限と公開許可を確認し、PoC専用環境で行ってください。
今回の実装作業ではログイン・外部デプロイ・公開設定の変更は行っていません。

1. CloudflareアカウントとWorkersを使える環境を用意します。
2. 必要なら`mock/wrangler.jsonc`の`name`をPoC用に変更します。
3. 次のコマンドを実行し、発行されたHTTPS URLを控えます。

```bash
npm exec -- wrangler login
npm run mock:deploy
```

APIの完全なURLは、発行されたWorker URLに次のパスを付けたものです。

```text
https://<Workerのホスト名>/api/v1/public/keybox_pins/lookup
```

公開モックはログイン不要で架空データのみを返します。

## GASの準備

### 1. Apps Script APIを有効にして認証する

1. 利用するGoogleアカウントで[Apps Scriptのユーザー設定](https://script.google.com/home/usersettings)を開きます。
2. 「Google Apps Script API」を有効にします。
3. このリポジトリのルートで認証します。

```bash
npm run clasp:login
```

認証ファイルはGit管理しません。`.clasprc.json`等をREADMEやコードに貼り付けないでください。
WorkspaceでAPIや匿名公開が制限される場合は、管理者への確認が必要です。

### 2. PoC専用のスタンドアロンGASを作成・紐付けする

次のAまたはBのどちらかを行います。

**A. ブラウザで作成する／既存のPoCに紐付ける**

1. [Apps Script](https://script.google.com/home)でPoC専用の新規プロジェクトを作るか、既存のPoCを開きます。
2. プロジェクトの設定から「スクリプトID」を控えます。デプロイIDとは別です。
3. 次のファイルを作り、`scriptId`を置き換えます。`rootDir`は`src`のままにします。

```bash
cp .clasp.json.example .clasp.json
```

**B. claspで新規作成する**

`.clasp.json`がまだない状態で実行します。

```bash
npm run clasp:create
```

claspは作成時に初期ファイルをダウンロードします。
本リポジトリの実装を上書きしないよう、保存先は`tmp/gas-init`にしてあります。
作成後、生成された`.clasp.json`の`rootDir`を **`tmp/gas-init`から`src`へ変更** してください。
`tmp/gas-init`の初期ファイルを`src`へコピーする必要はありません。

いずれの方法でも、`.clasp.json`はGit管理から除外されます。
`clasp push`は紐付け先のソースを更新するので、業務で使っている既存GASを指定しないでください。

### 3. 接続先をコードの許可リストに登録する

`src/Code.gs`の`APPROVED_LOOKUP_URLS_`の`mock`に、公開したモックの完全なURLを1件追加します。
以下のホスト名は例です。実際に発行されたものへ置き換えます。

```javascript
const APPROVED_LOOKUP_URLS_ = Object.freeze({
  mock: Object.freeze([
    "https://keybox-pins-poc.YOUR_SUBDOMAIN.workers.dev/api/v1/public/keybox_pins/lookup",
  ]),
  real: Object.freeze([]),
});
```

登録値は小文字のホスト名を持つHTTPS URLにし、クエリ・末尾の`/`・認証情報・フラグメントを付けません。
コードと次のScript Propertiesが完全一致しない場合は通信しません。
URLは秘密情報ではありません。トークンをコードへ追加しないでください。

### 4. Script Propertiesを設定する

GASの「プロジェクトの設定 → スクリプト プロパティ」で設定します。

| 名前                     | PoC用の設定                         | 用途                                               |
| ------------------------ | ----------------------------------- | -------------------------------------------------- |
| `LOOKUP_API_MODE`        | `mock`                              | 未設定時も`mock`。実APIは`real`を明示              |
| `LOOKUP_API_URL`         | 許可リストへ追加した完全なHTTPS URL | 中継先API                                          |
| `KAIGIWEB_API_TOKEN`     | **モックでは未設定**                | 必要な場合のみBearerトークンとして送信する検証候補 |
| `ALLOW_IFRAME_EMBEDDING` | 最初は未設定                        | 必要な場合のみ文字列`true`でALLOWALLを有効化       |

トークンは設定されていればmock/realのどちらでも中継先へ送信されます。
**モックに実API用トークンを流用しないでください。** PoC専用GASとプロパティを使います。
Script Propertiesはプロジェクト編集者が扱えるため、編集権限も限定してください。
プロパティ変更はバージョンとは別に反映されます。接続先切り替え時はURLとモードの組み合わせを確認します。

### 5. push対象を確認してGASへ反映する

```bash
npm run clasp:status
```

転送対象が次の3ファイルだけであることを確認します。

```text
src/appsscript.json
src/Code.gs
src/Index.html
```

```bash
npm test
npm run clasp:push
npm run clasp:open
```

`rootDir: src`と`.claspignore`の両方で対象を限定しています。
モック、テスト、node_modules、ローカル設定や認証ファイルはGASへ転送しません。

## Webアプリを公開・更新する

### 初回公開

1. GASエディタの「デプロイ → 新しいデプロイ」で種類を「ウェブアプリ」にします。
2. 次のユーザーとして実行：**自分（デプロイするユーザー）**。
3. アクセスできるユーザー：**全員（Googleに未ログインの人を含む設定）**。
4. デプロイ者が必要な外部通信権限を承認し、デプロイします。
5. バージョン付きデプロイの **`/exec` URL** とデプロイIDを控えます。

マニフェストにも`USER_DEPLOYING`と`ANYONE_ANONYMOUS`を指定しています。
画面の選択肢はアカウント・組織の制限で異なる場合があります。
匿名アクセスを選べない場合は、その制約を記録し、ログイン必須の結果を匿名アクセス成功として扱わないでください。
`/dev`は編集者用のテストURLなので、Sitesへの埋め込みや未ログイン確認には使用しません。

### コード更新

pushだけでは既存のバージョン付き`/exec`のコードは更新されません。
push後、「デプロイ → デプロイを管理 → 対象の編集」で新バージョンを選び、更新します。
同じデプロイを更新すれば、Sitesに埋め込んだURLを維持できます。

claspで行う場合は、作成されたバージョン番号を指定します。

```bash
npm run clasp:push
npm run clasp:version -- "PoC update"
npm run clasp:deployments
npm run clasp:update -- <DEPLOYMENT_ID> --versionNumber <VERSION_NUMBER> --description "PoC update"
```

CLIで新規デプロイする場合のコマンドも用意しています。

```bash
npm run clasp:version -- "PoC initial release"
npm run clasp:deploy -- --versionNumber <VERSION_NUMBER> --description "PoC initial release"
```

`<...>`は表示された実際の値で置き換えてください。
初回はブラウザで種類・実行者・公開範囲・必要な承認を確認する手順を推奨します。
CLIのコマンド名と引数は、固定したclaspの`--help`で確認しています。

## Google Sitesへ埋め込む

1. まずシークレットウィンドウで、未ログインのまま`/exec` URLを開きます。
2. Google Sitesの編集画面で「挿入 → 埋め込む」を選び、`/exec` URLを指定します。
3. フォームと結果が見切れない高さに調整し、Sitesを公開します。
4. 公開済みSitesの閲覧権限も一般公開にします。編集権限の公開は不要です。
5. 未ログインのシークレットウィンドウで、公開Sitesから`POC-OK`を検索します。

まず標準のX-Frame-Options設定のまま試してください。
埋め込みがブロックされ、必要性を確認できた場合に限り、Script Propertiesの
`ALLOW_IFRAME_EMBEDDING`を文字列`true`にして再読み込みします。

`ALLOWALL`はGoogle Sitesだけでなく**任意のサイトによる埋め込み**を許可します。
クリックジャッキングのリスクがあり、このPoCは埋め込み元を特定サイトへ限定していません。
実データで使う前に配信方式・埋め込み制御を見直す必要があります。

表示できない場合は、`/exec`単体、GASの公開範囲、Sitesの公開範囲、組織制限、
ブラウザの第三者Cookie・トラッキング防止の順に切り分けます。
プレビュー画面の表示だけで匿名アクセス成功とは判断しません。

## API契約と実装上の仮定

```http
GET /api/v1/public/keybox_pins/lookup?site_id=1&reservation_id_at_site=POC-OK
Accept: application/json
```

PoCは次のJSONがトップレベルで返ると仮定します。
実APIのJSONエンベロープは未確定です。`{status,data,errors}`等を自動推測して受け入れません。

```json
{
  "space_name": "PoC用会議室",
  "current_pin": { "pin": "0123", "valid_from": "2026-12-01" },
  "previous_pins": [
    { "pin": "0456", "valid_from": "2026-11-01" },
    { "pin": "0789", "valid_from": "2026-10-01" }
  ]
}
```

| 項目                  | PoCでの扱い                                                           |
| --------------------- | --------------------------------------------------------------------- |
| `site_id`             | 許可サイトのIDを文字列で渡す                                          |
| 予約番号              | 文字列・入力全体128文字以内・前後空白を除いて空でない・制御文字を拒否 |
| 会議室名              | 空でない文字列・200文字以内・制御文字を拒否                           |
| PIN                   | 半角数字1〜16桁の**文字列**。数値型を拒否                             |
| 有効開始日            | 実在する`YYYY-MM-DD`形式の日付                                        |
| `previous_pins`       | 配列必須。新しい順という仮定で先頭2件のみ返す。空配列も可             |
| 応答サイズ            | 文字列長65,536以内、履歴100件以内。全履歴の形を検証                   |
| 200                   | JSONと各フィールドを検証し、許可キーだけ返す                          |
| 404                   | 予約不存在・キャンセル・開示時間外・一意に特定不可を区別しない        |
| 422 / 429             | 入力確認 / 時間をおいて再試行する案内                                 |
| 500・その他・不正JSON | 一般的なエラー。生の本文は返さない                                    |
| 3xx                   | 追従せずエラー。トークンを別ホストへ送らない                          |
| 通信例外              | 詳細を記録・返却せず、通信失敗として扱う                              |

正式な文字数・PIN桁数・日付形式・履歴の並び順は、実API接続前に仕様と照合します。
終了日や追加の個人情報は返却・表示しません。
GASは検証済みPINをその検索結果としてブラウザに返しますが、ログ・キャッシュ・DB・Script Propertiesへ保存しません。
外部データの描画は`textContent`を使います。

### 対象予約サイト

ローカルのkaigiwebの`php/web/app/common/functions.php:39–52`で確認した定数です。
仮IDではありませんが、確認したローカルソースと接続先環境の一致は接続時にも確認してください。

| 表示名                                          | `site_id` |
| ----------------------------------------------- | --------- |
| ふれあい貸し会議室専用予約サイト（FureaiSpace） | `1`       |
| RoomKiosk                                       | `3`       |
| Spacee                                          | `11`      |
| スペースマーケット                              | `12`      |
| インスタベース                                  | `13`      |

Googleカレンダー（`2`）は対象外です。

### kaigiwebで確認したこと・未確認のこと

隣接するローカルソースを読み取り専用で調査しました。kaigiwebは変更していません。
以下のパスはkaigiwebリポジトリを基準にしています。

- `php/web/app/Consignor/Middleware/EnsureTokenIsValid.php:17–29`と
  `php/web/routes/consignor.php:221–226`に、掲載反映APIのBearer認証があります。
  `php/web/app/infosync/Services/EditSpaceContentService.php:58–76`にも呼び出しがあります。
  **別APIの実装なので、新規keybox APIも同じ認証・JSON形式であるとは断定できません。**
- 掲載者の認可は、`php/web/routes/consignor.php:314–316`の`consignor.verified`や
  `php/web/app/Consignor/Orchestrators/Syndication/ListingOrchestrator.php:37–60`、
  同ディレクトリの`SpaceGuard.php:48–65`によるスペース単位の権限・閉鎖状態の確認です。
  システム間のAPIトークン認証とは別の責務です。
- `php/web/app/Message/Contexts/DeliveryRequest/MessageComparator.php:24–37`と
  `php/web/app/Message/Services/DeliveryRequestRecorder.php:31–40`には、掲載サイトによるURLマスクを考慮する処理があります。
  Google Sitesを例外とする根拠は見つかりませんでした。
- 調査したソースでは、新規`keybox_pins`のlookup API実装は見つかりませんでした。
  外部の開発サーバーや旧MR !1518は未参照です。秘密情報の取得・コピーはしていません。

## 本番へ進める前に必要なこと

このPoCは利用者ログインを実装していません。予約番号だけでは本人確認が十分でない可能性があります。
GAS用トークンは**システム間認証**であり、入力した利用者本人の認証ではありません。

kaigiweb側で、予約照合、キャンセル判定、予約の一意性、開示可否、
**予約開始24時間前〜終了1時間後**の時間窓、レート制限を必ず強制してください。
GAS側のフォーム検証だけでは、不正利用を防げません。

GAS経由では、API側に見える送信元IPは一般利用者のIPとは限りません。
IPだけに依存しない制限、列挙攻撃対策、監視、トークンの更新・失効、GASの実行/外部通信枠の対策が必要です。
GETクエリの予約番号がAPI・CDN等のアクセスログへ残り得るため、保存・マスキングの方針も確認します。

実API接続は、契約・認証方式・公開条件と接続許可を確認してから、
`APPROVED_LOOKUP_URLS_.real`、`LOOKUP_API_MODE=real`、`LOOKUP_API_URL`を設定します。
初期の`real`許可リストは空で、誤って実APIへ接続しない構成です。
架空データでの成功を、実PINの匿名公開を認める根拠にしないでください。

## 検証状況と手動確認リスト

### ローカルで確認したこと

- `npm test`：27件成功。画面ロジック7件、GAS中継12件、Workersモック8件。
- 正常、404、422、429、500、通信例外、不正JSON・不正データを確認。
- 先頭0、履歴最大2件、再検索・入力変更・エラー時の消去、古い通信結果の破棄を確認。
- URL許可リスト、クエリのエンコード、リダイレクト拒否、トークン/個人情報の非返却を確認。
- ローカルWorkerの応答をGASスタブへ渡す契約テストを確認。
- claspのCLIヘルプと、設定例を使った`show-file-status`で転送対象3ファイルを確認。
- Wranglerの`deploy --dry-run`でローカルビルドを確認。外部公開はしていません。
- Wranglerのローカル実行環境をHTTPで呼び出し、架空データ・先頭0・応答ヘッダーを確認。
- Chromeのローカル画面で正常・履歴・入力変更時の消去・404を確認。幅375pxと320pxでも横スクロールなし。
  画面確認はGASサービスをスタブ化したプレビューであり、実GAS・Sitesの動作確認ではありません。

### 実環境で未実施の確認

- [ ] Workersモックの公開HTTPS URLへGASから接続できる
- [ ] デプロイ者による初回の認証と外部通信権限の承認
- [ ] バージョン付き`/exec`を未ログインで開き、実際の`UrlFetchApp`疎通を確認
- [ ] 公開Google Sites内でも未ログインで正常・エラー・履歴表示を確認
- [ ] スマートフォンの実機、第三者Cookie制限のある環境で確認
- [ ] Workspaceの公開・アクセス制約、ALLOWALLの必要性と設定を記録
- [ ] 実APIのURL、認証、JSONエンベロープ、サイトID、日付・履歴仕様を照合
- [ ] 本番移行に必要な本人確認・開示制限・レート制限の設計と承認
- [ ] 許可された検証用予約・掲載環境で、予約確定メッセージのSites URLがマスクされないか確認

Gitのコミット、GitHubへのpush、Google/Cloudflareへのログイン・公開デプロイ、実API接続は行っていません。
実環境で確認したら、確認日・環境・デプロイ版・結果をこのリストに追記してください。
予約番号・PIN・トークン・顧客情報を記録する必要はありません。

## 参考資料

- [clasp公式README](https://github.com/google/clasp)：コマンドと設定の基本
- [Apps Script Webアプリ](https://developers.google.com/apps-script/guides/web)：デプロイ、実行権限、Sitesへの埋め込み
- [Webアプリのマニフェスト](https://developers.google.com/apps-script/manifest/web-app-api-executable)：`ANYONE_ANONYMOUS`と`USER_DEPLOYING`
- [XFrameOptionsMode](https://developers.google.com/apps-script/reference/html/x-frame-options-mode)：`ALLOWALL`の動作とクリックジャッキングへの注意
- [Wranglerの設定](https://developers.cloudflare.com/workers/wrangler/configuration/)：Workersの設定
