# 会議室キーボックスPIN確認

会議室の予約番号とスペースIDを入力し、GASから自社APIへ問い合わせる。
API側で組み合わせを照合し、会議室の暗証番号（PIN）を返す。

## 背景

会議室の予約確定メッセージ上に、会議室のキーボックスPIN確認画面のURLを記載する。
このとき、独自オリジンのURLを記載すると、そのURLがマスクされてしまう。
Google SitesのURLはマスクされないため、キーボックスPIN確認サイトはGoogle Sitesに埋め込むことにする。

## 機能

```text
利用者のブラウザ
  └─ 公開Google Sites
       └─ GAS Webアプリの /exec URL（埋め込み）
            ├─ Index.html：フォームと結果表示
            └─ google.script.run → lookupPins()
                 └─ UrlFetchApp → 承認済みHTTPS API
                                  ├─ PoC：Workersモック
                                  └─ 本番：自社サーバ
```

- 予約番号とスペースIDの入力、API側での組み合わせの照合
- 会議室名、現在のPIN、有効開始日の表示（先頭の`0`を保持）
- 「開錠できない場合」を押したときだけ、直前のPINを最大2件表示
- 再検索・入力変更・エラー時のPIN消去、送信中の二重送信防止
- 404・422・429・500・通信失敗・不正JSONへの対応
- 本PoCでは、架空データだけを返すモックAPIを叩く。以下の予約番号とスペースIDの組み合わせに対応している。

| 予約番号 / スペースID                                         | APIの応答                             | 画面での期待結果                                    |
| ------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------- |
| `POC-OK` / `POC-SPACE-001`                                    | 200・架空の会議室・現在PIN `0123`     | 現在PINと開始日を表示（モックの履歴3件から最大2件） |
| `POC-OK-2` / `POC-SPACE-002`                                  | 200・別の架空の会議室・現在PIN `0099` | 現在PINと開始日を表示                               |
| `POC-NOT-FOUND` / `POC-SPACE-001`、未定義・不一致の組み合わせ | 404                                   | 詳細な理由を区別しない案内                          |
| 空欄・長すぎる予約番号やスペースID等                          | 422                                   | 入力確認の案内。画面/GASで先に拒否する場合あり      |
| `POC-RATE-LIMIT` / `POC-SPACE-001`                            | 429                                   | 時間をおいて再試行する案内                          |
| `POC-SERVER-ERROR` / `POC-SPACE-001`                          | 500                                   | 一般的なエラー案内                                  |
| `POC-INVALID-JSON` / `POC-SPACE-001`                          | 200・壊れたJSON                       | 一般的なエラー案内                                  |
| `POC-INVALID-DATA` / `POC-SPACE-001`                          | 200・数値型PIN                        | 一般的なエラー案内                                  |

## ファイル構成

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

## 検討事項

- 予約番号とスペースIDだけでは、本人確認が十分でない可能性がある。
- 自社サーバ側で、予約照合、キャンセル判定、予約の一意性、開示可否、**予約開始24時間前〜終了1時間後**の時間窓、レート制限などを強制する。

# テスト項目

## ローカルで確認済み

- `npm test`：28件成功。画面ロジック8件、GAS中継12件、Workersモック8件。
- 予約番号とスペースIDの一致・不一致、404、422、429、500、通信例外、不正JSON・不正データを確認。
- 先頭0、履歴最大2件、再検索・入力変更・エラー時の消去、古い通信結果の破棄を確認。
- URL許可リスト、クエリのエンコード、リダイレクト拒否、トークン/個人情報の非返却を確認。
- ローカルWorkerの応答をGASスタブへ渡す契約テストを確認。
- claspのCLIヘルプと、設定例を使った`show-file-status`で転送対象3ファイルを確認。
- Wranglerの`deploy --dry-run`でローカルビルドを確認。外部公開はしていません。
- Wranglerのローカル実行環境をHTTPで呼び出し、架空データ・先頭0・応答ヘッダーを確認。
- Chromeのローカル画面で正常・履歴・入力変更時の消去・404を確認。

## 本番環境でのテスト項目

- [ ] Workersモックの公開HTTPS URLへGASから接続できる
- [ ] デプロイ者による初回の認証と外部通信権限の承認
- [ ] バージョン付き`/exec`を未ログインで開き、実際の`UrlFetchApp`疎通を確認
- [ ] 公開Google Sites内でも未ログインで正常・エラー・履歴表示を確認
- [ ] スマートフォンの実機、第三者Cookie制限のある環境で確認
- [ ] Workspaceの公開・アクセス制約、ALLOWALLの必要性と設定を記録
- [ ] 実APIのURL、認証、JSONエンベロープ、予約番号・スペースの識別子、日付・履歴仕様を照合
- [ ] 本番移行に必要な本人確認・開示制限・レート制限の設計と承認
- [ ] 許可された検証用予約・掲載環境で、予約確定メッセージのSites URLがマスクされないか確認

# 起動方法

## モックAPIのテスト・公開

### APIのテスト

ローカルHTTPサーバーでモックAPIをテストする。

**Node.js 22.19.0以上** とnpmを入れる（`@google/clasp`は`3.4.1`、Wranglerは`4.173.1`）。

```bash
npm ci
npm test
```

localhost のサーバーを立てる。

```bash
npm run mock:dev -- --ip 127.0.0.1 --port 8787
```

別のターミナルで以下を実行し、接続を確認する。

```bash
curl --get 'http://127.0.0.1:8787/api/v1/public/keybox_pins/lookup' \
  --data-urlencode 'reservation_id=POC-OK' \
  --data-urlencode 'space_id=POC-SPACE-001'
```

### APIの公開

外部HTTPS疎通を確認するため、Cloudflare Workers にモックAPIをデプロイする。

1. CloudflareアカウントとWorkersを使える環境を用意する。
2. 必要なら`mock/wrangler.jsonc`の`name`をPoC用に変更。
3. 次のコマンドを実行し、発行されたHTTPS URLを控える（例：`https://<Workerのホスト名>/api/v1/public/keybox_pins/lookup`）

```bash
npm exec -- wrangler login
npm run mock:deploy
```

## GASの環境構築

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

| 名前                     | PoC用の設定                         | 用途                                         |
| ------------------------ | ----------------------------------- | -------------------------------------------- |
| `LOOKUP_API_MODE`        | `mock`                              | 未設定時も`mock`。実APIは`real`を明示        |
| `LOOKUP_API_URL`         | 許可リストへ追加した完全なHTTPS URL | 中継先API                                    |
| `ALLOW_IFRAME_EMBEDDING` | 最初は未設定                        | 必要な場合のみ文字列`true`でALLOWALLを有効化 |

本番環境では、上記以外に、会社固有のトークンを設定する必要があるかもしれない。
Script Propertiesはプロジェクト編集者が扱えるため、編集権限も限定する。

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

## GASのURLを公開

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
5. 未ログインのシークレットウィンドウで、公開Sitesから予約番号`POC-OK`・スペースID`POC-SPACE-001`を指定して検索します。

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
GET /api/v1/public/keybox_pins/lookup?reservation_id=POC-OK&space_id=POC-SPACE-001
Accept: application/json
```

上記のパラメータ名はPoC用の契約です。予約番号とスペースIDをAPIへ渡し、次のJSONがトップレベルで返ると仮定します。
実APIのパラメータ名やJSONエンベロープは未確定です。`{status,data,errors}`等を自動推測して受け入れません。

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

| 項目                  | PoCでの扱い                                                                            |
| --------------------- | -------------------------------------------------------------------------------------- |
| `space_id`            | スペースを指定する文字列・入力全体64文字以内・前後空白を除いて空でない・制御文字を拒否 |
| `reservation_id`      | 予約番号の文字列・入力全体128文字以内・前後空白を除いて空でない・制御文字を拒否        |
| 会議室名              | 空でない文字列・200文字以内・制御文字を拒否                                            |
| PIN                   | 半角数字1〜16桁の**文字列**。数値型を拒否                                              |
| 有効開始日            | 実在する`YYYY-MM-DD`形式の日付                                                         |
| `previous_pins`       | 配列必須。新しい順という仮定で先頭2件のみ返す。空配列も可                              |
| 応答サイズ            | 文字列長65,536以内、履歴100件以内。全履歴の形を検証                                    |
| 200                   | JSONと各フィールドを検証し、許可キーだけ返す                                           |
| 404                   | 予約不存在・キャンセル・開示時間外・一意に特定不可を区別しない                         |
| 422 / 429             | 入力確認 / 時間をおいて再試行する案内                                                  |
| 500・その他・不正JSON | 一般的なエラー。生の本文は返さない                                                     |
| 3xx                   | 追従せずエラー。トークンを別ホストへ送らない                                           |
| 通信例外              | 詳細を記録・返却せず、通信失敗として扱う                                               |

正式な文字数・PIN桁数・日付形式・履歴の並び順は、実API接続前に仕様と照合します。
GASは検証済みPINをその検索結果としてブラウザに返しますが、ログ・キャッシュ・DB・Script Propertiesへ保存しません。
外部データの描画は`textContent`を使います。

### 照合する予約・スペース

予約番号とスペースIDの一致は、照合先APIが判断します。GASは入力を検証して中継します。
PoCでは架空の組み合わせだけを使い、実際の予約・スペース情報は保持しません。

| 予約番号   | スペースID      |
| ---------- | --------------- |
| `POC-OK`   | `POC-SPACE-001` |
| `POC-OK-2` | `POC-SPACE-002` |

予約サイトの情報は保持・送信しません。未定義・不一致の組み合わせは同じ404として扱います。
