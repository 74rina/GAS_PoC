# 会議室キーボックスPIN確認

会議室の予約番号と会議室IDを入力し、キーボックスのPINを確認するサイトのPoC。

![demo](image.png)

## 1. 背景

会議室の予約確定メッセージ上に、会議室のキーボックスPIN確認画面のURLを記載する。
このとき、独自オリジンのURLを記載すると、そのURLがマスクされてしまう。

Google SitesのURLはマスクされないため、キーボックスPIN確認サイトはGoogle Sitesに埋め込むことにする。

## 2. 機能

```text
利用者のブラウザ
  └─ 公開Google Sites
       └─ GAS Webアプリの /exec URL（埋め込み）
            ├─ Index.html：フォームと結果表示
            └─ google.script.run → lookupPins()
                 ├─ PoC：API未設定のためCONFIG_ERROR（外部通信なし）
                 └─ 本番：UrlFetchApp → 自社API
```

- 予約番号とスペースIDの入力・検証、検索中の二重送信防止、エラー表示
- 将来のAPI接続に備えた、会議室名・現在のPIN・有効開始日の表示（先頭の`0`を保持）
- 「開錠できない場合」を押したときだけ、直前のPINを最大2件表示する処理
- 再検索・入力変更・エラー時のPIN消去
- 404・422・429・500・通信失敗・不正JSONへの対応

### ファイル構成

```text
GAS_PoC/
├─ src/
│  ├─ Code.gs              GASの画面配信・API中継
│  ├─ Index.html           フォーム・結果表示
│  └─ appsscript.json      GAS設定・外部通信スコープ
├─ tests/
│  ├─ frontend.test.js     画面の操作・表示テスト
│  ├─ gas.test.js          GASの入力・応答検証テスト
│  └─ gas-harness.js       GASサービスをNode.js上でスタブ化する仕組み
├─ .clasp.json.example
├─ .claspignore
├─ .gitignore
├─ package.json
├─ package-lock.json
└─ README.md
```

# 3. テスト項目

## 3-1. ローカルで確認済み

- `npm test`：18件。画面ロジック8件、GAS中継10件。
- 入力値検証、API未設定・未承認時の通信抑止、404、422、429、500、通信例外、不正JSON・不正データを確認。
- 先頭0、履歴最大2件、再検索・入力変更・エラー時の消去、古い通信結果の破棄を確認。
- URL許可リスト、クエリのエンコード、リダイレクト拒否、トークン/個人情報の非返却を確認。
- claspのCLIヘルプと、設定例を使った`show-file-status`で転送対象3ファイルを確認。
- Chromeのローカル画面で正常・履歴・入力変更時の消去・404を確認。

## 3-2. 本番環境でのテスト項目

- [ ] デプロイ者による初回の認証と外部通信権限の承認
- [ ] バージョン付き`/exec`を未ログインで開き、フォームが表示されることを確認
- [ ] 公開Google Sites内で検索し、API未設定の案内が表示され、PIN照会の外部通信が行われないことを確認
- [ ] スマートフォンの実機、第三者Cookie制限のある環境で確認
- [ ] Workspaceの公開・アクセス制約、ALLOWALLの必要性と設定を記録
- [ ] 実API接続前に、URL、認証、JSONエンベロープ、予約番号・スペースの識別子、日付・履歴仕様を照合
- [ ] 実API接続後に、GASからのHTTPS疎通と正常・エラー・履歴表示を確認
- [ ] 本番移行に必要な本人確認・開示制限・レート制限の設計と承認
- [ ] 許可された検証用予約・掲載環境で、予約確定メッセージのSites URLがマスクされないか確認

## 3-3. 検討事項

- 予約番号とスペースIDだけでは、本人確認が十分でない可能性がある。
- 自社サーバ側で、予約照合、キャンセル判定、予約の一意性、開示可否、**予約開始24時間前〜終了1時間後**の時間窓、レート制限などを強制する。

# 4. 起動方法

## 4-1. 依存関係の準備とテスト

ローカルでの自動テスト、claspによるGASのデプロイのために、**Node.js 22.19.0以上** とnpmを入れる。

GASの操作には`@google/clasp`の`3.4.1`を使用。

```bash
npm ci
npm test
```

## 4-2. GASの環境構築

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

1. [Apps Script](https://script.google.com/home)でPoC専用の新規プロジェクトを作るか、既存のPoCを開きます。
2. プロジェクトの設定から「スクリプトID」を控えます。デプロイIDとは別です。
3. 次のファイルを作り、`scriptId`を置き換えます。`rootDir`は`src`のままにします。

```bash
cp .clasp.json.example .clasp.json
```

`clasp push`は紐付け先のソースを更新するので、業務で使っている既存GASを指定しないでください。

### 3. API未接続の状態にする

今回のPoCでは、外部APIに接続しない。

`src/Code.gs` のAPI接続先の許可リストは空のままにする。

```javascript
const APPROVED_LOOKUP_URLS_ = Object.freeze([]);
```

本番環境では、ここに自社APIのエンドポイントURLを追加する。

### 4. Script Propertiesを設定する

GASの「プロジェクトの設定 → スクリプト プロパティ」を開き、以下を確認する。

| 名前                     | 今回の設定   | 用途                                                           |
| ------------------------ | ------------ | -------------------------------------------------------------- |
| `LOOKUP_API_URL`         | 未設定       | 将来のAPI接続先                                                |
| `ALLOW_IFRAME_EMBEDDING` | 最初は未設定 | Google Sitesへの埋め込みがブロックされる場合のみ `true` に設定 |

`LOOKUP_API_URL` は、実APIの仕様が確定してから設定する。

### 5. テストしてGASへ反映する

まず、自動テストを実行する。

```bash
npm test
```

次に、GASへの転送対象が以下の3ファイルだけであることを確認する。

```bash
npm run clasp:status
```

```text
src/appsscript.json
src/Code.gs
src/Index.html
```

問題がなければGASへ反映する。

```bash
npm run clasp:push
npm run clasp:open
```

### 6. GASをウェブアプリとして公開する

**初回公開**

1. GASエディタで「デプロイ → 新しいデプロイ」を選択する。
2. 種類を「ウェブアプリ」にする。
3. 次のユーザーとして実行：**自分（デプロイするユーザー）**。
4. アクセスできるユーザー：**全員（未ログインユーザーを含む）**。
5. 必要な権限を確認・承認してデプロイする。
6. 発行された `/exec` URLを控える。

※ 公開範囲はGoogle Workspaceの管理者設定によって制限される場合がある。匿名アクセスを選択できない場合は、その制約を確認する。

**コードの更新**

コードを変更した場合は、以下の手順で既存のデプロイを更新する。

1. `npm run clasp:push` でコードをGASへ反映する。
2. GASエディタで「デプロイ → デプロイを管理」を開く。
3. 対象のデプロイを編集し、新しいバージョンを選択する。
4. 「デプロイ」を実行する。

同じデプロイを更新することで、既存の `/exec` URLを維持できる。

※ `/dev` URLは編集者向けのテスト用であり、Google Sitesへの埋め込みには `/exec` URLを使用する。

## 4-3. Google Sitesへ埋め込む

1. シークレットウィンドウで `/exec` URLを開き、Googleにログインしていない状態でも画面が表示されることを確認する。
2. Google Sitesの編集画面で「挿入 → 埋め込む」を選択し、GASの `/exec` URLを指定する。
3. フォームや結果表示が見切れないように埋め込み領域の高さを調整し、Sitesを公開する。
4. Google Sitesの閲覧権限を一般公開に設定する（編集権限は公開しない）。
5. 公開したSitesをシークレットウィンドウで開き、予約番号とスペースIDを入力して検索する。
6. API未接続のため、GASから `CONFIG_ERROR` が返り、画面に「現在、暗証番号を確認できません。時間をおいて、もう一度お試しください。」と表示されることを確認する。

**埋め込みがブロックされる場合**

まず標準のX-Frame-Options設定で試す。埋め込みがブロックされた場合に限り、GASのScript Propertiesで `ALLOW_IFRAME_EMBEDDING` を文字列 `true` に設定して再確認する。

`ALLOWALL` を有効にすると、Google Sites以外の任意のサイトからも埋め込み可能になる。クリックジャッキングのリスクがあるため、実データを扱う前に埋め込み制御を見直すこと。

**画面が表示されない場合**

以下の順番で確認する。

1. GASの `/exec` URLが単独で開けるか。
2. GASの公開範囲が正しく設定
