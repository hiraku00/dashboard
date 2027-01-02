# デプロイとAccess設定

## 前提

- Cloudflareアカウントへログイン済み
- `wrangler.jsonc` のD1/R2 bindingが現行環境を指している
- 本番データのバックアップ済み
- Accessの通常認証とcollector用Service Authを区別して管理

## D1 migration

migrationを確認してから本番へ適用します。

```bash
npx wrangler d1 migrations list hiraku-watch-list --remote
npx wrangler d1 migrations apply hiraku-watch-list --remote
```

migration適用後は、主要APIと既存画面を確認します。既存データの破壊や大量更新を伴うmigrationは、事前バックアップと復旧手順を用意します。

## Worker deploy

本番WorkerはGitHub Actionsから自動デプロイします。`main`へのpush、つまりPRのmergeが成功すると、次の順序で実行されます。

1. Node.js 24.x（LTS）をセットアップ
2. `npm ci`でlockfileどおりに依存関係をインストール
3. `npm run lint`で静的解析を実行
4. `npm run typecheck`でTypeScriptコンパイラチェックを実行
5. `npm test`でbuildと回帰テストを実行
6. `npm run smoke:browser`で、ビルドした本番用のバンドルを使い捨てのD1・R2で動かし、ブラウザで全画面を開いて確認（JS・CSSが届く、画面が動く、スマホで横にはみ出さない、Watch ListとTo Doに追加して保存できる）
7. 検証成功時だけ `wrangler deploy --config wrangler.jsonc` を実行
8. `npm run smoke:production`で本番を確認。画面とAPIが Access に守られていること（未認証で Access のログインへ転送されること）と、確認用のトークンがあれば、新しい版が動いてD1・R2に届くこと・CSSとJSが配信されていること

PR時の検証は `.github/workflows/ci.yml`、本番デプロイは `.github/workflows/deploy-production.yml` で管理します。デプロイの同時実行は1件に制限し、先行デプロイが完了してから次のデプロイを開始します。

`npm run typecheck`は、`wrangler types`で型定義を生成してから`tsc --noEmit`で型を検査します（意味型エラーも失敗になります）。PR時の `ci.yml` は、これに加えて本番依存の `npm audit --omit=dev --audit-level=high` を実行し、high 以上の既知の脆弱性があれば止めます。

GitHubのproduction Environmentには、次のSecretsを登録します。値はリポジトリへ保存しません。

- `CLOUDFLARE_API_TOKEN`: 本番Workerのデプロイに必要な権限だけを付与したCloudflare API Token
- `CLOUDFLARE_ACCOUNT_ID`: `wrangler.jsonc` のWorkerが属するCloudflareアカウントID
- `SMOKE_ACCESS_CLIENT_ID`・`SMOKE_ACCESS_CLIENT_SECRET`（任意）: デプロイ直後の確認のトークン（下の「デプロイ直後の確認のトークン」）。無ければ、デプロイ後の確認は入口だけになり、実行結果に注意が出ます

API TokenはWorkersのデプロイ権限に絞り、不要なD1/R2管理権限やAccount全体の編集権限を付与しません。

ブラウザの確認を手元で動かすには、先に`npm run build`と、ブラウザの取得（`npx playwright-core install chromium-headless-shell`）が要ります。別のChromiumを使うときは、環境変数`SMOKE_CHROME_PATH`で実行ファイルを指します。普段のChromeは自動で更新され、部品と合わない版だと途中で落ちることがあります（Chrome 158で確認）。

既存の手動コマンドは障害対応・Actionsの再現確認用に残します。

```bash
npm test
npm run build
npx wrangler deploy --config wrangler.jsonc
```

D1 migrationはWorkerデプロイに含めません。migrationが必要な変更では、バックアップ、migration確認、適用、画面確認を別の手順として実行します。

デプロイ後に次を確認します。

- `/` がAccess認証後に表示される
- Watch Listの一覧/APIが取得できる
- TextTube本文、Markdown表、Mermaid、目次が表示される
- Manage Assetの最新日付、stETH、通貨推移、保管場所が表示される
- `/settings/storage` に利用状況が表示される

## Access

### ブラウザ

Workerの本番URLをAccess Applicationに登録し、個人アカウントだけを許可するポリシーを設定します。公開URLだけでD1/R2へ到達できる構成にしません。

### collector

collectorの同期エンドポイントにService Authを要求します。client ID/secretはMacのKeychainに保存し、collectorの環境変数には実行時だけ渡します。

Keychainサービス:

- `manage-asset:portal-sync`

collector側の設定:

```text
PORTAL_URL=https://dashboard.hiraku00.workers.dev
PORTAL_SYNC_CLIENT_ID=<Keychainから実行時に設定>
```

secret値をファイルに固定保存せず、Service Tokenを再発行した場合はKeychainとAccess側を同時に更新します。

### Worker側の検証

Accessはホスト名ごとの設定なので、Accessに覆われないホスト名でWorkerに届いたリクエストは、Access側では何も検査されません。Worker自身も、Accessが付けるJWT（`cf-access-jwt-assertion`ヘッダー、またはブラウザの`CF_Authorization` Cookie）の署名・発行元・AUD・期限を検証し、無効なら403を返します（`app/lib/access.ts`）。

- 有効にする値はWorkerのsecretです: `ACCESS_TEAM_DOMAIN`（`<team>.cloudflareaccess.com`）と`ACCESS_AUD`（Access ApplicationのAUD）。2つそろうと有効になり、どちらかが欠けると何もしません。
- `wrangler.jsonc`の`vars`には書きません。ローカル開発とworkersテストにも効いて、JWTの無いリクエストがすべて403になるためです。
- 本番では2026-11-17に有効化しました。値の確かめ方: 未認証で本番を叩いたときの転送先URLの`kid=`がAUD、ホスト名がチーム名です。
- 全員が403になったときは、`npx wrangler secret delete ACCESS_TEAM_DOMAIN`で無効に戻せます。
- 静的ファイル（CSS・JS・画像）はWorkerを通らないので対象外で、これまでどおりAccessだけが守ります。

#### iPhone 食事記録アプリのトークン

iPhone アプリ（`~/Practice/meal-log`）は専用の Service Token `meal-log-ios` を使います。Access 側では Service Auth の専用ポリシー「meal-log-ios service token」をアプリに付けています。Worker の secret `ACCESS_APP_CLIENT_IDS` にこのトークンの client id（複数ならカンマ区切り）を入れると、そのトークンは `/api/meals` 以下だけを呼べて、機械専用の API（`/api/meals/pending` など）は403になります。

```bash
npx wrangler secret put ACCESS_APP_CLIENT_IDS
```

#### 筋トレアプリ（Workout Log）のトークン

iPhone アプリ Workout Log（`~/Practice/gym-app`）は専用の Service Token `workout-log-ios` を使います（[筋トレ記録の設計](workout-log-design.md) §3）。Zero Trust の Service Tokens で作り（期限は1年）、Access アプリの Service Auth ポリシーに足し、Client ID を Worker の secret に入れます。入れたトークンは `POST /api/workouts/sync` だけを呼べて、ほかのパスはすべて403です。

```bash
npx wrangler secret put ACCESS_WORKOUT_CLIENT_IDS
```

secret が無いと、このトークンは collector 用のトークンと同じ範囲を呼べます。`ACCESS_TEAM_DOMAIN`・`ACCESS_AUD` が無いと、パスの制限は働きません。端末を失くしたときは Zero Trust でトークンを失効させます。

#### ヘルスケアのショートカットのトークン

iPhone のショートカット（[ヘルスケアとショートカット](health-shortcut.md)）は専用の Service Token `health-shortcut` を使います。Worker の secret `ACCESS_HEALTH_CLIENT_IDS` にこのトークンの client id を入れると、そのトークンは `POST /api/health/daily` だけを呼べて、ほかのパスは403になります。

```bash
npx wrangler secret put ACCESS_HEALTH_CLIENT_IDS
```

secret が無いと、このトークンは collector 用のトークンと同じ範囲を呼べます。

#### デプロイ直後の確認のトークン

GitHub Actions がデプロイのあとに `GET /api/deploy-check` を呼ぶための、専用の Service Token です。このAPIが返すのは、動いている版のコミット番号と、D1・R2に届くかどうかだけで、画面や保存データの中身は返しません。

1. Zero Trust の Service Tokens で `deploy-check` を作り（期限は1年）、Access アプリに Service Auth のポリシーを足してこのトークンを入れる
2. **先に** Worker の secret に Client ID を入れる。入れると、このトークンは `/api/deploy-check` だけを呼べて、ほかのパスは403になります

   ```bash
   npx wrangler secret put ACCESS_DEPLOY_CHECK_CLIENT_IDS
   ```

3. GitHub の production Environment に `SMOKE_ACCESS_CLIENT_ID` と `SMOKE_ACCESS_CLIENT_SECRET` を入れる

secret を入れ忘れると、このトークンは collector 用のトークンと同じ範囲を呼べてしまいます。確認のたびに `/api/items` が403になることも見ているので、入れ忘れていればデプロイの実行が失敗して分かります。期限が切れたときも、デプロイ後の確認が失敗します（デプロイ自体は済んでいます）。

#### ちきりんオプチャの同期API

`collector/line_openchat` は同じService Token（Keychain `manage-asset:portal-sync`）で `POST /api/openchat/sync` と `GET /api/openchat/ledger` を呼びます。Access Applicationの保護対象は `dashboard.hiraku00.workers.dev` のホスト全体（パス指定なし）で、Service Authポリシー「manage-asset portal sync」がアプリ全体に付いているため、`/api/openchat/*` にも追加の設定は不要です（2026-09-24にダッシュボードで確認）。今後、保護対象をパス単位に絞る場合は、`/api/openchat/*` を `/api/manage-asset/sync` と同じService Authの対象に含めてください。

本番D1には `migrations/0009_openchat.sql` を `wrangler d1 execute DB --remote --file=...` で直接適用済みです（2026-09-24）。`migrations apply` は使いません: 本番はこれまで `ensureSchema()` で表を作ってきたため、0004〜0008も未適用と記録されており、全部を流し直してしまいます。0009は `CREATE ... IF NOT EXISTS` だけなので、デプロイ後に `ensureSchema()`（schema version 5）が同じ内容を流しても安全です。

`migrations/0010_openchat_note_meta.sql`（人が編集する放送局・放送タイトル・リンクの表 `openchat_note_meta`、schema version 6）は**まだ本番へ適用していません**。デプロイ前に、0009と同じ方法（`wrangler d1 execute DB --remote --file=migrations/0010_openchat_note_meta.sql`）で適用します。`CREATE TABLE IF NOT EXISTS` だけなので、`ensureSchema()` が先に表を作っていても安全です。

`migrations/0013_openchat_note_thumbnails.sql`（一覧のサムネイルの表 `openchat_note_thumbnails`、schema version 9）は、既存分の一括取得（`scripts/backfill-openchat-thumbnails.mjs --apply`）が同じ定義の表を先に作ったため、本番には作成済みです（2026-09-29）。`CREATE TABLE IF NOT EXISTS` だけなので、`ensureSchema()` や migration を流しても安全です。

## R2

`wrangler.jsonc` の `FILES` bindingが `hiraku-portal-files` を指します。本文・原本の書き込み後、D1のrevision/台帳との対応を確認します。R2の利用量は日次reconciliationで確認し、上限に近づいた場合は新規原本の保持期間や不要オブジェクトを見直します。

## ロールバック

Workerの表示/API不具合は直前のWorker versionへ戻します（`npx wrangler deployments list`で版を確かめ、`npx wrangler rollback <version-id>`）。デプロイ後の確認が失敗しても、自動では戻しません。D1 migrationは自動逆戻しせず、必要なら逆migrationまたはバックアップからの復旧を計画します。R2オブジェクトは削除前に参照元とバックアップを確認します。
