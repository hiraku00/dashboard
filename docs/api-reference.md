# API一覧

すべてのAPIはWorker配下の認証済みルートです。本番ではCloudflare Accessを経由し、ブラウザの通常操作とcollectorのService Authを区別します。正確な入力スキーマは各route実装を正とします。

## Watch List

| パス                                   | 用途                                                                                                                              |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/items`                       | 検索（`q`はタイトル・内容・人物・番組名・リンクのURL/表示名に部分一致。48バイトを超える検索語はD1のLIKE制限を避けるため切り詰める）、絞り込み、ページング付き一覧。各項目に`thumbnailUrl`（サムネイル画像のURL、なければ空文字）を含む。                         |
| `POST /api/items`                      | 項目作成。レスポンスの`textTubeCandidates`に、リンク中のYouTube動画ID（重複除く）を返す。画面がこれを1件ずつ`POST /api/text-tube/imports/run`へ渡してTextTubeへ自動登録する。各項目のYouTubeリンクには`textTube`（`reflected`/`running`/`failed`/`none`）が付く。 |
| `POST /api/watch-list/link-preview` | リンク先のページから番組情報（`preview`: `creatorName`=放送局、`seriesTitle`=番組名/チャンネル名、`title`）と、転送を辿った後のURL（`url`）を返す。Watch Listの「リンクから入力」とちきりんオプチャ詳細の「リンクから番組情報を取得」が共用する。YouTubeは動画ページを読み取り（bot判定されたらoEmbedで補う。APIキーは使用しない）、TVerは公開JSON、NHK ONE・テレ東BIZなどはページのHTMLから読む。 |
| `GET /api/items/:id`                   | 項目詳細                                                                                                                          |
| `PATCH /api/items/:id`                 | 項目更新。`textTubeCandidates`は、この保存で**新しく追加された**YouTubeリンクの動画IDのみ。                                                                                                                          |
| `DELETE /api/items/:id`                | 論理削除                                                                                                                          |
| `GET /api/stats`                       | 一覧用集計                                                                                                                        |
| `POST /api/imports`                    | Watch Listデータのインポート（最大200件）。保存時にリンク先のサムネイルも取得する（先頭16件まで）。レスポンスの`thumbnails`に`looked` / `found` / `skipped`を返す。 |
| `GET /api/exports`                     | バックアップ用エクスポート                                                                                                        |

## TextTube

| パス                                      | 用途                                                                                                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/text-tube/videos`               | 検索（`q`はタイトル・チャンネル名に部分一致。48バイトを超える検索語は切り詰める）・一覧                                                                                                                     |
| `POST /api/text-tube/videos`              | コンテンツ作成                                                                                                                                              |
| `GET /api/text-tube/videos/:id`           | コンテンツ詳細                                                                                                                                              |
| `PATCH /api/text-tube/videos/:id`         | メタデータ更新                                                                                                                                              |
| `DELETE /api/text-tube/videos/:id`        | コンテンツ削除                                                                                                                                              |
| `POST /api/text-tube/videos/:id/document` | Markdown本文・revision保存                                                                                                                                  |
| `POST /api/text-tube/youtube-preview`     | YouTube Data API v3でメタデータ、Supadataで既存YouTube字幕を取得してTextTube入力用データを返す。`YOUTUBE_DATA_API_KEY` と `SUPADATA_API_KEY` Secretが必要。 |
| `POST /api/text-tube/imports/run`         | `{ youtubeVideoId, itemId? }`で1本をTextTubeへ登録（動画情報＋字幕、要約は空）。結果は`reflected`（既にある）/`running`（別で実行中）/`done`/`failed`。自動登録と手動の「TextTubeへ反映」の共通の窓口。 |
| `GET /api/text-tube/imports/attention`    | 対応が必要な登録（`failed`、または10分以上進んでいない`stuck`）の一覧。Watch List上部の帯が使う。                                                              |
| `POST /api/text-tube/imports/:id/dismiss` | 上記の帯から1件を閉じる。                                                                                                                                   |
| `GET /api/meals?date=YYYY-MM-DD`          | 食事記録（`/meals`）。その日の食事と、確認が要る食事（解析待ち・解析中・確認待ち・失敗）。栄養は23項目（`app/lib/meal-nutrients.ts`。リン・亜鉛・葉酸・コレステロールは後から足した項目）。`target`（その日に効く目標）と`body`（その日・直近・その日より前の最後の体重。`today`・`latest`・`previous`）も返す。 |
| `POST /api/meals`                         | 食事を1件記録（multipart。`photo`を1〜4枚=ブラウザで縮小したJPEG（マイメニューからは`menuItems`と`menuId`、履歴・検索からは`pickedItems`（`{kind:"food",foodCode,label,grams}`か`{kind:"past",itemId,grams}`。栄養値はサーバーが読み直す）を付け、写真は任意・解析なしで確定）、`eatenAt`・`mealType`・`placeKind`・`placeName`・`note`）。解析待ちで保存して、すぐ返す。 `clientRequestId`（UUID、任意）が同じ食事があれば、保存せず200 `{ id, day, status, duplicate: true }`（再送用）。 |
| `PUT /api/meals/:id`                      | 品目をまるごと入れ替え（`confirm: true`で確定）。栄養の値と合計は、サーバーが`per100 × grams`で計算し直す。解析中の食事は409。任意の`baseUpdatedAt`（食事の`updatedAt`）がいまの値と違えば409（`code: "stale"`。ほかの画面で直されたものを上書きしない）。 |
| `POST /api/meals/:id`                     | `{ action: "reanalyze", note?, answers? }`でもう一度解析する（解析待ちに戻す）。`note` はメモを書き換える。`answers`（`[{ question, answer }]`）は「確かめたいこと」への答えで、メモとは別に前の答えへ足す（同じ問いは置き換え、最大12組）。食事の応答には `answers` が付く。 |
| `POST /api/meals/:id`                     | `{ action: "copy", eatenAt, mealType }`で、確定済みの食事を別の時刻・食事の種類に複製する（品目・場所を写す。写真・メモは写さない。確定前は409）。 |
| `POST /api/meals/:id`                     | `{ action: "keep_photo", photoId }`で写真を1枚だけ残す（ほかの写真は、記録と R2 から消す。元には戻せない。解析待ち・解析中は409）。 |
| `DELETE /api/meals/:id`                   | 食事を消す（論理削除。写真は残る）。 |
| `POST /api/meals/:id/photos`・`DELETE /api/meals/:id/photos?photoId=` | 記録した食事の写真を足す・差し替える(multipart `photo`、`replacePhotoId`任意)・消す。解析待ち・解析中は409、4枚まで。消した写真は戻せない。 |
| `PUT /api/meals/item-images`・`GET /api/meals/item-images/:id` | 品目の名前ごとの代表の画像(multipart `name`・`photo`)。過去の食事の写真は変えない。`GET /api/meals/history`は`imageId`(差し替えた画像)か`photoId`(最初に写真付きで記録した食事の写真)を付ける。 |
| `GET /api/meals/photos/:id`               | 食事の写真（R2は公開せず、この経路でだけ配る）。 |
| `POST /api/meals/place-link`              | `{ text }`（地図リンクか、リンクを含む共有の文）から `{ url, name, lat, lng, resolved }`。Google マップの短縮リンクは、Google マップのホストの中だけ転送をたどって店名と位置を読む。他のサイトのリンクは取りに行かない。保存はしない。 |
| `POST /api/meals/menus`・`PUT`/`DELETE /api/meals/menus/:id` | マイメニュー（よく食べる食事の定番セット）の作成・入れ替え・削除。詳しくは [meal-my-menu.md](meal-my-menu.md)。 |
| `POST /api/meals/custom-foods`・`PUT /api/meals/custom-foods/:code` | 成分表に無い食品（ソース・包装食品）を、栄養表示の値（基準量あたり）から作る・直す。 |
| `GET /api/meals/targets?date=`・`PUT /api/meals/targets` | 1日の目安（目標）。PUTは`{ effectiveFrom, mode: calc/manual, profile, kcal?, pfc, overrides? }`。calcのkcalはサーバーが計算し直す。その日に効く行を読む（無ければ最も早い設定）。[meal-next-design.md](meal-next-design.md) §3。 |
| `GET /api/meals/history?mealType=&q=`     | 履歴から記録するための候補。過去60日に確定した品目を名前でまとめて最大30件（回数の多い順）。量と場所（`placeKind`・`placeName`・`placeUrl`）は最後に記録したもの。 |
| `GET /api/meals/stats?from=&to=`          | 推移タブ用。期間（最大92日）の日ごとの合計（食事のある日だけ）・体重・期間に効く目標。`meals.totals`だけを読む。 |
| `PUT /api/meals/body`・`DELETE /api/meals/body?day=` | その日の体重（と体脂肪率）を記録・削除（1日1件）。 |
| `GET /api/meals/foods?q=`                 | 成分表の食品を名前で探す（最大20件）。 |
| `/api/meals` 以下の全応答                 | ヘッダー `X-Meal-Api: 1`（iPhone アプリが版の違いを知るため）。 |
| `GET /api/meals/status?ids=`              | 食事の状態だけを `{ meals: [{ id, status, updatedAt }] }` で返す（最大20件。消した食事は含まない）。 |
| `GET /api/meals/foods/export?version=`    | 成分表の全件（自分の食品を含む）を `{ version, foods: [{ code, name, source, per100 }] }` で返す。手元の版と同じなら304。 |
| `GET /api/meals/pending`                  | **Service Tokenのみ**。Macの解析が、解析待ちの食事を取る（取った食事は解析中になり、30分戻らなければ解析待ちに戻る）。 |
| `POST /api/meals/:id/analysis`            | **Service Tokenのみ**。Macの解析結果（`status: "ready"`と品目、または`"failed"`と理由）。画面で直した・確定した食事は409で上書きしない。 |
| `POST /api/meals/foods`                   | **Service Tokenのみ**。成分表の取り込み（1リクエスト40件まで。同じ`foodCode`は上書き）。 |
| `GET /api/settings/storage`               | R2使用量に加え、TextTube字幕APIの実消費クレジット・取得試行・最終取得日時を返す。                                                                           |

## ちきりんオプチャ

| パス | 用途 |
| --- | --- |
| `POST /api/openchat/sync` | collectorの同期。`start` → `notes`（1リクエスト10ノート・60コメントまで。同じノートのコメントを複数リクエストに分けてよい）→ `complete`。ノート・コメントはcollectorが発行したidでupsertするので、再送しても結果は変わらない。壊れたノートは結果に`error`を付け、ほかのノートは保存する。Cloudflare AccessのService Tokenで保護する。 |
| `GET /api/openchat/programs` | 画面用の一覧。`q`（番組名・ちきりんの本文）、`kind=all\|thread\|comment`、`page`（1始まり。既定は1）、`limit`（最大50、既定20）。ちきりんのスレッド、またはちきりんのコメントがあるノートだけを新しい順に返す。ほかの人のコメント本文は返さない。 |
| `PUT /api/openchat/programs/:id` | 人が編集する情報の保存。`{ broadcaster, episodeTitle, links: [{ url, label }] }`（放送局40字・放送タイトル200字・リンク5件まで、URLは http/https のみ。不正なら400で理由を返す）。collector の同期データとは別のテーブルに保存し、同期で上書きされない。一覧に載らないノートは404。 |
| `GET /api/openchat/programs/:id` | 詳細。1番組のスレッド主の投稿（`noteBody`）とちきりんのコメント全部を `{ program }` で返す。一覧に載らない（ちきりんが関わらない）・削除済み・存在しないノートは404。 |
| `GET /api/openchat/ledger?confirm=restore` | collectorのローカル台帳を失ったときの復元用。読み取り行数が多いので、`confirm=restore`が無いと400を返す。本文は先頭200字だけ。 |

## 作業日報

auto-daily-report の送信スクリプトから呼ぶ。どれもCloudflare AccessのService Tokenからの呼び出しだけを受け付け、ブラウザでログインした人からの呼び出しは403を返す（`app/lib/access.ts` の `requireServiceToken`）。画面・GET APIはまだ無い。

| パス | 用途 |
| --- | --- |
| `POST /api/daily-reports` | 取り込み。`{ reports: [{ date: "YYYY-MM-DD", markdown }] }`（1リクエスト20件・1件64KBまで。超えたら全体を400）。本文のsha256をサーバーで計算し、登録済みと同じなら `skipped`（何も書かない）。変わっていれば解析・タグ付けし、書き直し前の原本の退避・`daily_reports` のupsert・正規化とタグの作り直しを1回のbatchで行う。解析できない日報も `parseStatus: "failed"` で保存する。応答は `{ created, updated, skipped, errors, results: [{ date, status, parseStatus, warnings, error? }] }`（`status` は `created`/`updated`/`skipped`/`error`）。1件の誤り（日付の形・空の本文・大きすぎる本文）はその件の `error` にし、全体は200 |
| `POST /api/daily-reports/reparse` | `parser_version` が古い日報を、D1の原本から最大20件解析し直す。`{ reparsed, remaining }` を返すので、`remaining` が0になるまで繰り返し呼ぶ |
| `DELETE /api/daily-reports/:date` | その日付の日報を、正規化・タグ・改訂も含めて消す。`{ deleted: date }`。無ければ404、日付の形が違えば400。画面に削除ボタンは無く、auto-daily-report の `sync_dashboard.py --delete YYMMDD` から呼ぶ |
| `POST /api/daily-report-summaries` | 週次・月次サマリの取り込み。`{ summaries: [{ kind: "week" \| "month", periodStart, periodEnd, markdown }] }`（1リクエスト20件・1件64KBまで。超えたら全体を400）。週は `periodStart` が月曜で `periodEnd` がその6日後、月は `periodStart` が1日で `periodEnd` がその月の末日。sha256をサーバーで計算し、登録済みと同じなら `skipped`（何も書かない）、変わっていれば上書きする（改訂は残さない）。解析はしない。応答は `{ created, updated, skipped, errors, results: [{ kind, periodStart, status, error? }] }`。1件の誤り（kind・期間・空の本文・大きすぎる本文）はその件の `error` にし、全体は200 |
| `DELETE /api/daily-report-summaries/:kind/:periodStart` | そのサマリを消す。`{ deleted: { kind, periodStart } }`。無ければ404、kindか期間の始まりの形が違えば400 |

## デプロイの確認

| パス | 用途 |
| --- | --- |
| `GET /api/deploy-check` | デプロイ直後の確認（GitHub Actions の専用トークンはここだけ呼べる）。`{ ok, sha, checks: { db, wallet2, files } }` を返す。`sha` は動いている版のコミット番号（手で配信した版は `null`）。D1・R2 のどれかに届かなければ503 |

## ヘルスケア

| パス | 用途 |
| --- | --- |
| `POST /api/health/daily` | iPhone のショートカットからの取り込み。`{ lines: "項目名|日付|値\n...", series: { steps: ["日付|値", ...], ... }, days: [{ day, steps, distanceKm, activeKcal, restingHr, hrv, weightKg, bodyFatPct }], sleep: [{ start, end, stage }], sleepFrom }`（`lines` は全項目を1つのループで作る行、`series` は項目ごとの行、`days` は日ごとの辞書で、どれでも・組み合わせてもよい。120日分・睡眠の記録2000件まで）。同じ日は置き換え、届いていない項目は消さない。体重・体脂肪率は食事の `body_logs` を置き換える。読めない値はその値だけ捨てて `warnings` に書き、全体は200。詳しくは[ヘルスケアとショートカット](health-shortcut.md) |

## 筋トレ（/api/workouts）

iPhone アプリ Workout Log との同期と、Web の保存。設計は [workout-log-design.md](workout-log-design.md)。

| パス | 用途 |
| --- | --- |
| `POST /api/workouts/sync` | アプリとの同期（アプリ専用の Service Token はここだけ呼べる）。`{ cursor, app: { version, weightUnit, oneRMFormula }, templates: [...], upserts: [{ baseRev, workout }], deletes: [{ id, baseRev }] }` → `{ accepted: [{ id, rev }], conflicts: [{ id, rev, workout, deleted }], changes: [{ id, rev, workout }], deleted: [{ id, rev }], cursor, more }`。`upserts` は20件まで（超えたら413）。`baseRev` が今の `rev` と同じなら書いて `rev + 1`、内容が同じなら何もしない、違えば `conflicts`（Web の内容を返し、アプリの内容は控えに残す）。`cursor` より後に Web で直した・消した分を `changes`・`deleted` で返す（`cursor: 0` は全件。50件ずつで `more: true` ならもう一度送る） |
| `PUT /api/workouts/:id` | Web で直す。`{ baseRev, day, name, notes, editedStartAt, editedEndAt, exercises: [{ id?, templateId, notes, sets: [{ id?, weightKg, bodyweight, reps, done, completedAt?, comment }] }] }` をまるごと入れ替える（`id` が無ければサーバーが振る）。`baseRev` が違えば409（`code: "stale"`）、トレーニング中は409（`code: "active"`）、知らない種目は400（`code: "template"`）。直す前の内容は控えに残る |
| `DELETE /api/workouts/:id?baseRev=` | 印だけ付けて消す（`deleted_at`）。トレーニング中・`baseRev` 違いは409 |
| `POST /api/workouts/:id/restore` | `{ revisionId? }`。無ければ削除を取り消す。あればその控えの内容に戻す（いまの内容も控える） |
| `GET /api/workouts/:id/revisions` | 控えの一覧（新しい順、20件まで）。理由は `web_edit`・`conflict`・`restore` |

ID は小文字にそろえて保存します（アプリは大文字の UUID を送るので、アプリ側は大文字小文字を区別せずに比べてください）。重さは kg、自重のセットは `weightKg: null, bodyweight: true`。

## To Do

| パス | 用途 |
| --- | --- |
| `GET /api/todos/board?date=YYYY-MM-DD` | 日別ボードを返す。対象日の繰り返しタスクを重複なく生成する（テンプレート作成日より前の日付には生成しない）。 |
| `POST /api/todos/tasks` | 単発タスクを作成する。 |
| `GET/PATCH/DELETE /api/todos/tasks/:id` | タスク詳細、編集、論理削除。更新はversion競合を検出する。 |
| `POST /api/todos/tasks/:id/move` | リスト移動と並び順更新を行う。 |
| `GET/POST /api/todos/routines` | 繰り返しタスクの一覧と作成。 |
| `PATCH/DELETE /api/todos/routines/:id` | 繰り返しタスクの編集（タイトル・メモ・繰り返し設定・優先度）、停止・再開、論理削除。更新はversion競合を検出する。 |

## Manage Asset

| パス                                    | 用途                             |
| --------------------------------------- | -------------------------------- |
| `GET /api/manage-asset/state`           | 最新スナップショットと表示用集計 |
| `GET /api/manage-asset/history`         | 日次・通貨・保管場所別履歴。`days`で期間を絞る。`summary=1`を付けると、資産概要が使う項目（ID・日付・合計）だけを返す（約1/6のサイズ）。`fields=currency`を付けると、通貨推移が読む項目だけに削った行を返す（約半分のサイズ） |
| `POST /api/manage-asset/history-import` | 履歴データの移行                 |
| `POST /api/manage-asset/sync`           | collectorスナップショットの同期  |
| `GET /api/lido-rewards`                 | Lido報酬データ                   |
| `GET /api/usd-jpy-rates`                | 為替レート履歴                   |
| `GET /api/providers`                    | 取得元・保管場所情報             |

## ポータル・ストレージ

| パス                               | 用途                                 |
| ---------------------------------- | ------------------------------------ |
| `GET /api/portal/summary`          | ポータルホーム用の機能概要・最新状態 |
| `GET /api/settings/storage`        | D1/R2利用量、カテゴリ、上限警告      |
| `POST /api/cron/reconcile-storage` | R2台帳と利用量の照合と、D1のテーブルごとの容量の計測（手動。日次は毎日0時(バンコク時間)のcronで同じことを行う） |
| `POST /api/settings/storage/measure` | 使用量画面の「今日の分を計測」。D1のテーブルごとの容量を、今日(バンコク時間)の分が無いときだけ計測する。計測済みなら409 |

## 認証の扱い

ブラウザ操作はAccessの通常セッションを使用します。collectorの同期と作業日報の取り込みはAccess Service Authのclient ID/secretを使用し、外部APIキーを同期APIへ渡しません。認証失敗はデータ取得成功として記録しません。
