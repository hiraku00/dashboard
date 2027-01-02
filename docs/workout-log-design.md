# 筋トレ記録（/workouts）設計書

iPhone アプリ **Workout Log**（別リポジトリ `~/Practice/gym-app`）の記録を dashboard に取り込み、`/workouts`（タブ名「筋トレ」）で見る・直せるようにする。

> 状態: **dashboard 側（W1・W2・W3）を実装済み**（2026-12-06）。アプリ側（A1・A2、§6）は未実装。§13 が作る順番、§14 が決めたこと（すべて推奨どおり）。

## 実装との違い（dashboard 側）

| 項目 | 設計 | 実装 |
| --- | --- | --- |
| ID の形 | UUID | 小文字の英数字とハイフン（6〜64字）。小文字にそろえて保存する |
| 同じ内容の再送 | 内容を比べて rev を進めない | `workouts.content_hash`（並びを固定した内容の SHA-256）で比べる。`baseRev` が違っても内容が同じならぶつかりにしない |
| 取りこぼしの受け取り | 50件ずつ | `more: true` と、50件目の `seq` を `cursor` にして返す |
| 通し番号 | 記録ごとに +1 | SQL の batch の中で `workout_sync_meta.seq` を +1 して記録に写す（途中で飛ばない） |
| 画面のタブ | クライアントの切り替え | サーバーで描く（`?tab=`）。開いたタブの分だけ D1 を読む |
| 控えの「元に戻す」の数秒表示 | あり | 削除した記録の一覧の「戻す」だけ |
| 実機で確かめること（§11） | — | 未実施（アプリ側がまだ無い）。本番の API は叩いていない |

## 0. 前提（変えないこと）

- **記録はアプリから。** Web には「ワークアウトを新しく作る」ボタンを置かない。Web でできるのは、アプリが送った記録を**見る・直す・消す（と戻す）**だけ。
- **アプリはオフラインで使えるまま。** ジムで電波が無くても記録できることが Workout Log のいちばんの前提。正本は端末の SwiftData のままにし、dashboard は「同期した写し＋Web での修正」を持つ。食事（meal-log。D1 が正本で、アプリはクライアント）とはここが違う。
- **費用は0円。** 有料 API は使わない。Cloudflare Free（Worker の CPU 10ms・D1 の読み取り 500万行/日）の中で動かす。
- **日付の境目は Asia/Bangkok。** アプリの `Workout.date` は端末の暦の 0:00（実データでは `17:00Z` ＝ バンコク 0:00）。アプリは `day`（`YYYY-MM-DD`）を送り、サーバーは日付を `day` で持つ。
- **Mac のバックアップ・自動復元（`scripts/daily_backup.sh`・`DataBackupImporter`）はそのまま残す。** dashboard への同期は別の仕組みとして足す。

いまのデータ量（2026-12-06 の Mac 側バックアップ）: ワークアウト 44件（2026-08-30〜12-05）、種目の記録 242、セット 1,168（うち自重 248）、種目 17（プリセット16＋カスタム）。ワークアウト名・メモはまだ全件空。

## 1. 全体の流れ

```text
[iPhone: Workout Log]                                  [dashboard (Worker + D1)]
 SwiftData（正本）
   │ 前面に来た・ホームに戻った・ワークアウトを終えた
   ▼
 SyncEngine
   │ ① 変わったワークアウトだけ（内容のハッシュで判定）
   │    POST /api/workouts/sync  ───────────────▶  rev を比べて書く／ぶつかったら控えを残す
   │ ② 同じ応答で、Web で直された分を受け取る  ◀───  seq > cursor の変更（Web で直した・消した分）
   ▼
 SwiftData に反映（同じ ID のまま入れ替え）                    │
                                                              ▼
                                         [/workouts] 見る・直す（PUT）・消す（DELETE）・戻す
```

- 1回の同期は **1往復**（送る＋受け取るを同じリクエストで）。送る物が多い初回だけ、20件ずつに分けて繰り返す。
- 同期の失敗は記録に影響しない（端末に残っていて、次の機会に送る）。

## 2. 方式の比較（なぜアプリから直接送るか）

| 方式 | 良い点 | 悪い点 | 判断 |
| --- | --- | --- | --- |
| **アプリから直接送る（双方向）** | すぐ届く。Web で直した分をアプリに戻せる | アプリに同期の処理とトークンが要る | **採用** |
| Mac の collector がバックアップ JSON を D1 へ上げる | アプリを変えなくてよい | 最大1日遅れる。**Web で直しても、次の取り込みで上書きされる**（アプリに戻す道が無い） | 不採用（Web で直せる、という要件を満たせない） |
| アプリを D1 正本のクライアントにする（meal-log 型） | 正本が1つ | ジムでの電波切れに弱い。アプリの作りを大きく変える | 不採用 |

## 3. 認証

食事アプリ・ヘルスケアのショートカットと同じ、**アプリ専用の Service Token**（`app/lib/access.ts`）。

1. Cloudflare Zero Trust → Service Tokens で `workout-log-ios` を作る（期限1年）。Access アプリの Service Auth ポリシーに足す。
2. Worker の secret `ACCESS_WORKOUT_CLIENT_IDS`（カンマ区切り）。`restrictedPaths()` に1行足し、このトークンは **`/api/workouts/sync` だけ**を呼べる（Web 用の PUT・DELETE や他の API は 403）。`requireServiceToken()` の機械専用 API も 403（既存の仕組みでそうなる）。
3. secret が無いときは今と同じ動き。`wrangler.jsonc` の `vars` には書かない。
4. 端末へのトークンの入れ方は meal-log の §4.3 と同じ: Mac のキーチェーン `workout-log:ios-token` → `scripts/push_connection.sh` が `devicectl device copy to` で `Documents/workoutlog_connection.json` を送る → アプリが起動時に iOS の Keychain へ移してファイルを消す。予備として 設定 → 接続 で貼り付けても入れられる。

## 4. データ（D1）

`migrations/0043_workouts.sql` と `db/index.ts` の `ensureSchema()`（schema version 40）の両方に足す。

### 4.1 テーブル

| テーブル | 主な列 | メモ |
| --- | --- | --- |
| `workout_templates` | `id`(PK, アプリの UUID), `name`, `category`, `muscle_group`, `is_custom`, `is_archived`, `exercise_key`, `updated_at` | アプリの `ExerciseTemplate`。毎回の同期で全件送られる（17件程度）。Web からは変えない |
| `workouts` | `id`(PK), `day`, `name`, `notes`, `is_active`, `edited_start_at`, `edited_end_at`, `start_at`, `end_at`, `training_sec`, `exercise_count`, `set_count`, `rep_count`, `volume_kg`, `rev`, `seq`, `updated_by`(app/web), `created_at`, `updated_at`, `deleted_at` | 1回のトレーニング。集計値はキャッシュ（一覧・推移でセットを読まない） |
| `workout_exercises` | `id`(PK), `workout_id`, `position`, `template_id`, `exercise_key`, `name`, `category`, `notes`, `sets`(JSON), `day`, `set_count`, `volume_kg`, `max_weight_kg`, `best_e1rm_epley`, `best_e1rm_oconner`, `best_bw_reps` | ワークアウトの中の1種目。**セットは JSON で持つ**（行を増やさない。直すときは種目ごと入れ替える）。`name`・`category` は記録時の写し |
| `workout_revisions` | `id`(PK, 連番), `workout_id`, `rev`, `reason`(web_edit/conflict/delete), `source`(app/web), `snapshot`(JSON), `created_at` | 直す前・ぶつかったときの控え。1ワークアウトにつき新しい20件まで |
| `workout_sync_meta` | `key`(PK), `value` | `seq`（変更の通し番号）・アプリの設定（`weightUnit`・`oneRMFormula`）・最後の同期時刻・アプリの版 |

索引: `workouts(day) WHERE deleted_at IS NULL`、`workouts(seq)`、`workout_exercises(workout_id, position)`、`workout_exercises(exercise_key, day)`、`workout_revisions(workout_id, id)`。

### 4.2 セットの JSON

```json
{ "id": "UUID", "order": 0, "weightKg": 32.5, "bodyweight": false, "reps": 10, "done": true, "completedAt": "2026-12-05T11:42:10Z", "comment": "" }
```

- アプリの自重（`weight == -1`）は、API と D1 では `weightKg: null, bodyweight: true` にする（-1 をサーバーに持ち込まない）。アプリ側の変換で -1 に戻す。
- 重さは **kg で持つ**（アプリと同じ）。表示はアプリの単位設定（同期で届く `weightUnit`）に合わせる。

### 4.3 同じ種目の判定（`exercise_key`）

アプリは「内蔵種目は名前が同じなら同じ種目（プリセットの入れ直しで ID が変わっても）、カスタム種目は ID が同じときだけ」と判定する（`representsSameExercise`）。サーバーも同じにする:

- 内蔵（`is_custom = 0`）: `name:<種目名>`
- カスタム: `id:<UUID>`

種目ごとの推移・自己ベストは `exercise_key` でまとめる。

### 4.4 キャッシュの計算（アプリと同じ定義）

| 値 | 定義（アプリのコード） |
| --- | --- |
| 総ボリューム | 完了セットの 重量×回数 の合計。自重は0（`volumeContribution`） |
| セット数・回数 | 完了セットだけ（`totalSets`・`totalReps`） |
| 種目数 | 完了セットが1つ以上ある種目（`completedExerciseCount`） |
| 推定1RM | Epley: 重量×(1+回数÷30)、O'Conner: 重量×(1+回数×0.025)。完了・自重でない・重量と回数が正のセットの最大。両方の式で持っておき、表示はアプリの設定の式 |
| 開始・終了 | 手で直した時刻があればそれ。無ければ、**その日（バンコク）のうちに**完了したセットの `completedAt` の最小・最大（後日まとめて入れた分は数えない） |
| トレーニング時間 | 開始と終了がそろい、終了 ≥ 開始のときだけ |

計算は `app/lib/workout-stats.ts`（純粋関数）に1つだけ置き、同期・Web の保存の両方から使う。テストで、アプリの既存テスト（`WorkoutLogTests`）と同じ値になることを確かめる。

### 4.5 D1 の読み取りの見積もり

| 操作 | 読む行 |
| --- | --- |
| 履歴タブ（1か月＋選んだ日） | その月のワークアウト ≈15 ＋ その日の種目 ≈6 ＋ 種目 ≈17 |
| 推移タブ（1年） | ワークアウト ≈150（集計値のキャッシュだけ） |
| 種目タブ | `workout_exercises` を `exercise_key` で集計（1年で ≈1,500。必要な列だけ） |
| アプリの同期（変更なし） | `seq > cursor` の索引で 0〜数行 ＋ 設定1行 |

1日 500万行の上限に対して桁が4つ以上小さい。

## 5. 同期の約束（rev・seq・ぶつかり）

### 5.1 用語

- **rev**: ワークアウトごとの版。サーバーで書くたびに +1。アプリは「最後にそろえた rev」（`baseRev`）を覚えておく。
- **seq**: サーバー全体の変更の通し番号。書くたびに `workout_sync_meta.seq` を +1 してその行に付ける（D1 の batch は1つのトランザクションなので番号が飛ばない）。アプリは「ここまで受け取った」`cursor` を覚えておく。
- **内容ハッシュ**: アプリがワークアウトの写し（§6.2 の DTO を並びを固定して JSON にしたもの）から作る SHA-256。最後にそろえたときのハッシュと違えば「端末で変わった」とみなす。

### 5.2 `POST /api/workouts/sync`

要求:

```json
{
  "cursor": 128,
  "app": { "version": "1.8", "weightUnit": "kg", "oneRMFormula": "epley" },
  "templates": [ { "id": "…", "name": "チェストプレス", "category": "胸", "muscleGroup": "大胸筋", "isCustom": false, "isArchived": false } ],
  "upserts": [ { "baseRev": 3, "workout": { "id": "…", "day": "2026-12-05", "name": "", "notes": "", "isActive": false, "editedStartAt": null, "editedEndAt": null, "exercises": [ { "id": "…", "order": 0, "templateId": "…", "notes": "", "sets": [ … ] } ] } } ],
  "deletes": [ { "id": "…", "baseRev": 5 } ]
}
```

応答:

```json
{
  "accepted": [ { "id": "…", "rev": 4 } ],
  "conflicts": [ { "id": "…", "rev": 6, "workout": { … }, "deleted": false } ],
  "changes": [ { "id": "…", "rev": 7, "workout": { … } } ],
  "deleted": [ { "id": "…", "rev": 8 } ],
  "cursor": 131
}
```

サーバーの処理（1リクエストで1つの batch）:

1. `templates` を `id` で upsert（Web からは変えないので常にアプリが正）。
2. `upserts` の各件:
   - サーバーに無い（新しい）→ 書く。`rev = 1`。
   - `baseRev` が今の `rev` と同じ → 書く。`rev + 1`。
   - 違う（その間に Web で直された・消された）→ **ぶつかり**（§5.3）。
3. `deletes` の各件: `baseRev` が同じなら `deleted_at` を入れる（**消すのは印だけ**。Web から戻せる）。違えばぶつかり。
4. `cursor` より後の変更のうち、**`updated_by = 'web'`** のもの（Web で直した・消した・戻した）を `changes`・`deleted` で返す。いまアプリから届いて書いた分は返さない。
5. `app` を `workout_sync_meta` に書く（Web の表示単位・1RM の式に使う）。

1回に受ける `upserts` は20件まで（超えたら 413。アプリは分けて送る）。Worker の CPU を短く保つため、集計の計算は §4.4 の軽い足し算だけにする。

### 5.3 ぶつかったとき

同じワークアウトを、アプリでも Web でも直していた場合（アプリが送る前に Web で直した）。

- **Web の修正を残す。** アプリから届いた内容は `workout_revisions` に `reason = conflict, source = app` で控え、`conflicts` で Web 側の内容を返す。アプリはそれで端末の記録を入れ替える。
- Web の履歴タブで、そのワークアウトに「アプリの内容と食い違いがありました」と出し、控えを見比べて「アプリの内容に戻す」を押せる（§8.4）。
- 理由: Web で直すのは「あとで見直して直す」意図的な操作で、アプリで同じ記録を同時に直すことは少ない。どちらを選んでも**消えた側は控えに残る**ので、取り返せる。
- 削除とぶつかった場合も同じ考え方: アプリで消した記録を Web で直していた → Web の内容を残してアプリに戻す（アプリはその ID を墓標から外して取り込む）。Web で消した記録をアプリで直していた → 消したままにし、アプリの内容は控えに残す（`conflicts` の `deleted: true`）。
- **進行中（`is_active = 1`）のワークアウトは Web で直せない**（読むだけ）。トレーニング中にぶつかることは起きない。

### 5.4 アプリでの削除

- 送る削除は、**アプリで削除の操作をした記録だけ**: `DeletedWorkoutTombstones` に入っていて、かつ一度サーバーとそろえた（`baseRev` を持つ）ID。端末に「無い」ことからは削除を推し量らない（データが消えた端末から全件削除が飛ぶのを防ぐ）。
- 設定の「全データを削除」も同じ道を通る（墓標を記録しているので、サーバーでも印が付く）。Web の「削除した記録」から戻せる。

### 5.5 端末のデータが消えた・入れ直したとき

- 同期の状態（各ワークアウトの `baseRev`・ハッシュ、`cursor`）は SwiftData の中に置くので、データと一緒に消える。
- Mac のバックアップから復元された記録は「まだそろえていない」記録として扱われ、次の同期で送られる。サーバーに同じ ID があり `baseRev` が無い（=0）ので、**サーバーが新しければぶつかり**として Web 側（サーバー）の内容が端末に戻る。サーバーと同じ内容なら（ハッシュ一致）そのまま `rev` だけそろえる。
- 加えて、初回（`cursor = 0`）は「Web で直した分」だけでなく**サーバーの全件**を `changes` で返し、端末に無い記録（バックアップより新しい分）も戻す。これで dashboard が2つ目のバックアップにもなる。ただし `deleted_at` の記録と、端末の墓標にある ID は戻さない。

## 6. アプリ側（gym-app）の変更

API の型の正本は dashboard（`app/lib/workout-model.ts`・`docs/api-reference.md`）。変えたらアプリの DTO も同じ日に直す（meal-log と同じ約束）。

### 6.1 足すもの

| 物 | 内容 |
| --- | --- |
| `Core/Sync/WorkoutSyncState`（SwiftData） | `workoutID`, `baseRev`, `contentHash`, `syncedAt` |
| `Core/Sync/SyncMeta`（SwiftData、1件） | `cursor`, `lastSuccessAt`, `lastError` |
| `Core/Sync/WorkoutDTO` | §5.2 の形。`DataBackup.swift` の写しを作る処理と共通にする（`WorkoutBackup` から作れるようにする） |
| `Core/Sync/SyncEngine` | 送る物を選ぶ → 20件ずつ POST → 応答を反映。同時に2つ走らない（actor） |
| `Core/Sync/RemoteApplier` | `changes`・`conflicts` を SwiftData へ。**同じ ID のまま**ワークアウトの種目・セットを入れ替える。`deleted` は端末で削除し、墓標にも記録する（Mac の復元で生き返らないように） |
| `Core/Auth/ConnectionStore` | Keychain のトークン。meal-log の同名のものを写す |
| `scripts/push_connection.sh` | §3 の4 |

既存の `SwiftData` モデル（`Workout` など）には列を足さない（同期の状態は別のモデルに置く）。マイグレーションは新しいモデルを足すだけで済む。

### 6.2 いつ同期するか

- アプリが前面に来たとき（`scenePhase == .active`）: 受け取りを主に。
- ホームに戻ったとき（`.background`）: いまの JSON 書き出しの直後に、`beginBackgroundTask` の中で送る。
- ワークアウトを終えたとき（`isActive` が false になったとき）。
- 進行中のワークアウトも送る（Web で「進行中」と見える）。ただし入力のたびには送らない。
- 失敗したら何もしない（次の機会に送る）。3回続けて失敗したら同期タブに理由を出す。

### 6.3 Web の変更を反映するとき

- 進行中のワークアウトを開いているときは、そのワークアウトへの反映を後回しにする（入力中の画面が変わらないように。Web では進行中は直せないので、来るのは消した場合だけ）。
- 反映したあと `WorkoutSyncState` の `baseRev` とハッシュを、受け取った内容でそろえる（送り返さない）。
- Web で日付を動かした記録は、`day` から端末の暦の 0:00 を作って `Workout.date` に入れる。
- Web で完了にしたセットは `completedAt` が null で来る（開始・終了の自動計算には入らない。アプリと同じく「後からまとめて入れた分」扱い）。

### 6.4 同期タブ（`SyncStatusView`）に足す

「dashboard」の段: 最後に同期した時刻・送っていない記録の数・最後の失敗の理由・「今すぐ同期」ボタン・トークンの状態（未設定／設定済み）。いまの「バックアップ」「リビルド」と同じ行の形にする。

## 7. Web の API（Access のログインで使う）

| メソッドとパス | 内容 |
| --- | --- |
| `PUT /api/workouts/:id` | `{ baseRev, day, name, notes, editedStartAt, editedEndAt, exercises: [{ id?, templateId, notes, sets: [...] }] }` でまるごと入れ替え。サーバーが集計値を計算し直す。`baseRev` が違えば 409（`code: "stale"`、「アプリから新しい内容が届いていました」）。進行中は 409（`code: "active"`）。直す前の内容を `workout_revisions`（web_edit）に残す |
| `DELETE /api/workouts/:id?baseRev=` | 印だけ付けて消す。進行中は 409 |
| `POST /api/workouts/:id/restore` | `{ revisionId? }`。無ければ削除を取り消す。あればその控えの内容に戻す（`rev` を進め、`updated_by = 'web'` なのでアプリに届く） |
| `GET /api/workouts/:id/revisions` | 控えの一覧（日時・理由・どちらから・種目とセットの要約） |

新しい種目・セットの ID はサーバーが UUID を振る（アプリが同じ ID で取り込む）。`templateId` は `workout_templates` にある物だけ受け付ける（Web では種目を新しく作らない）。

読むのは Server Component（`app/workouts/page.tsx` → `app/lib/queries/workouts.ts`）で、1回の `batch` で読む（ヘルスケア・食事と同じ）。

## 8. 画面（/workouts）

### 8.1 方向宣言

- ジョブ: アプリで付けた記録を、大きい画面で**見返して、間違いを直す**。記録そのものはアプリでする。
- レジスター: 主=精密、副=達成。数字（重量・回数・1RM）が主役。自己ベストの更新だけ少し祝う。
- サーフェス: web（PC が主、スマホ幅でも崩れない）。
- パレット: dashboard 共通（地 `#eef0f5`・面 `var(--surface)`・文字 `#1d1d1f`・補助 `#6e6e73`・アクセント `#0a84ff`）。完了・自己ベストは `--good #16824a`。危険（削除）は `--danger`。カテゴリに色を付けない（アプリもカテゴリはアイコンだけで色分けしていない）。
- タイポ: 既存の日本語サンセリフ。数値は `tabular-nums`・右揃え（アプリの「数値は右揃えと等幅数字」と同じ）。
- 余白リズム: 8px グリッド。パネルは `asset-panel`、表は `asset-table`。
- モーション: 160ms ease-out。状態変化だけ。`prefers-reduced-motion` で止める。
- シグネチャー: **アプリと同じ列順の表**（セット / 重量 / 回数 / 推定1RM / 完了）。アプリで見た記録が、そのまま大きく並ぶ。
- 禁じ手: Web に「記録を始める」を置くこと、カードの中に説明の段落を置くこと、カテゴリを色で塗り分けること、iOS の見た目（角丸の大きいカード・すりガラス）を Web に持ち込むこと。

### 8.2 タブとツールバー

既存の画面と同じく **期間はツールバー、切り口はタブ**（`PortalHeader` の中に置く `asset-tabs`。スマホ幅ではこれだけが上に残る）。アプリの「ホーム / 履歴 / 種目」に合わせる。

| タブ | `?tab=` | 中身 |
| --- | --- | --- |
| 履歴（既定） | なし | 月のカレンダー＋選んだ日の記録。ここで直す |
| 推移 | `stats` | 期間の数字とグラフ |
| 種目 | `exercises` | 種目ごとの自己ベスト・最後にやった日・推移 |

### 8.3 履歴タブ

```text
┌ 筋トレ ────────────────────────────────────────────────────────┐
│ 履歴   推移   種目                                              最後の同期 12/6 10:33 │
└──────────────────────────────────────────────────────┘
 ‹  2026年12月  ›   今日へ

┌ カレンダー（左 320px）─┐ ┌ 12/5(金) ─────────────────────────── [直す] [⋯] ┐
│ 月 火 水 木 金 土 日   │ │ 18:02 – 19:10（1時間8分）・5種目・18セット・総ボリューム 6,420 kg │
│  1  2  3 ●4 ●5  6  7   │ │ ▲ 自己ベスト: チェストプレス 推定1RM 62.5 → 65.0 kg             │
│  8 …                   │ ├─────────────────────────────────────┤
│ 今月 9回・総 54,300 kg │ │ チェストプレス  胸                                 1,520 kg │
└────────────────────┘ │  セット  重量      回数  推定1RM  完了                        │
                          │   1     40.0 kg   10    53.3     ✓                           │
                          │   2     45.0 kg    8    57.0     ✓   「最後きつい」           │
                          │ チンニング  背中                              自重・最大 8回 │
                          │   1     自重        8     —       ✓                          │
                          └─────────────────────────────────────┘
 ▸ 削除した記録（2）
```

- カレンダーは記録のある日に点（アプリのカレンダーと同じ印）。今日は輪。押すとその日（`?date=`）を右に出す。同じ日に複数あれば縦に並べる。
- 見出しの行: 時刻（アプリと同じ「開始 – 終了（時間）」、無ければ `--:--`）、種目数・セット数・総ボリューム。進行中なら「進行中」の札を付け、「直す」を出さない。
- 自己ベストの行: その日に更新したもの（アプリの「ベスト更新」と同じ定義: その日より前の記録の最大を超えた推定1RM、自重は最大回数）。
- 種目ごとの表: 列はアプリと同じ順。完了していないセットは薄く（文字色 `--faint`）、完了は ✓ と緑。セットのメモは行の右に小さく。種目のメモは種目名の下。
- 単位はアプリの設定（lbs なら lbs）。表の右上に「kg / lbs」を小さく出す。
- スマホ幅ではカレンダーを上に折りたたみ（月の見出しだけ）、記録を下に出す。

### 8.4 直す

「直す」を押すと、そのワークアウトのパネルだけが入力に変わる（別ページに移らない。食事の「内容を見る・直す」と同じ扱い）。

- 見出し: 日付（日付の入力）、名前、開始・終了（時刻の入力。「セットの記録時刻に戻す」で手入力を外す）、メモ。
- 種目: 名前の横に ↑ ↓（並べ替え）・「外す」。下に「種目を足す」（種目の一覧から選ぶ。カテゴリで絞る `select`）。種目を差し替える `select` も名前の位置に。
- セット: 重量（数値。横に「自重」のチェック。自重なら重量は入れない）・回数・完了のチェック・メモ。行の右に「外す」。下に「セットを足す」（前のセットの重量・回数を写す。アプリの「前セットの自動継承」と同じ）。
- 推定1RM・総ボリュームは入力に合わせてその場で計算し直す（D1 を読まない）。
- 「保存」で `PUT`。409 `stale` なら「アプリから新しい内容が届いていました。読み直してから直してください」と出し、「読み直す」で取り直す（入力は捨てる前に確認）。「やめる」で元に戻す。
- `⋯` メニュー: 「この記録を消す」（確認の上で消す。直後に「元に戻す」を数秒出す）・「控えを見る」（§8.5）。
- 保存すると、次にアプリが前面に来たときにアプリへ届く。保存の直後に「アプリには次に開いたときに届きます」と1行出す。

### 8.5 控え（ぶつかり・修正の履歴）

- ワークアウトのパネルの上に、ぶつかりの控えがあれば「アプリの内容と食い違いがありました（12/6 10:33）」の帯。押すと控えの一覧を開く。
- 一覧: 日時・理由（Web で直す前／アプリから届いた別の内容／削除）・要約（種目数・セット数・総ボリューム）。1件を開くと、いまの内容と並べて違うセルに印を付ける。「この内容に戻す」で `restore`。
- 「削除した記録」は履歴タブの下に畳んで置く。日付・種目数・消した日時と「戻す」。

### 8.6 推移タブ

```text
 [1か月 | 3か月 | 1年]

┌ 回数 ─┐┌ 総ボリューム ─┐┌ トレーニング時間 ─┐┌ 自己ベスト更新 ─┐
│ 9回     ││ 54,300 kg        ││ 平均 1時間5分        ││ 4種目              │
│ 前の期間 7回 ││ 前の期間 48,100 ││ 前の期間 58分        ││                    │
└──────┘└────────┘└──────────┘└─────────┘
┌ 総ボリューム（1回ごと・棒）────────────┐┌ 週ごとの回数（棒）──────┐
└─────────────────────────┘└────────────────┘
┌ カテゴリごとのセット数（横棒: 胸・背中・脚・肩・腕・体幹）┐
```

- 数字の札は「主数値＋前の期間」の2行だけ（使用量画面の作法: 説明の段落を置かない）。
- グラフはヘルスケアのタブの SVG の部品（`BarChart`・`LineChart`）を使い回す。記録の無い日は描かない。
- 期間は `?range=month|quarter|year`（既定は3か月）。

### 8.7 種目タブ

- 左: カテゴリごとに種目の表（種目名・自己ベスト（推定1RM、自重は最大回数）・最後にやった日・回数）。アーカイブした種目は畳んだ下に。アプリの種目ライブラリの並び（カテゴリ順: 胸・背中・脚・肩・腕・体幹）に合わせる。
- 右: 選んだ種目（`?exercise=<exercise_key>`）の推定1RM の折れ線と、1回ごとの表（日付・いちばん重いセット・セット×回数・ボリューム）。日付を押すと履歴タブのその日へ。

### 8.8 ナビゲーション

`portal-nav.tsx` の「食事」の隣に `["/workouts", "筋トレ"]`。使用量の画面（`app/settings/storage/page.tsx`・`d1-table-usage.ts`）に新しい表を足す。

## 9. ファイルの置き場所（dashboard）

| ファイル | 内容 |
| --- | --- |
| `migrations/0043_workouts.sql`・`db/index.ts` | §4.1（schema version 40） |
| `app/lib/workout-model.ts` | DTO・型（契約の正本） |
| `app/lib/workout-input.ts` | 同期・PUT の入力の検証（ID は UUID、`day` は日付、重量 0〜999.9、回数 0〜999、セット 50 まで、種目 30 まで、文字は 500 字まで） |
| `app/lib/workout-stats.ts` | §4.4 の計算（純粋関数） |
| `app/lib/workout-store.ts` | 同期・保存・削除・戻す（batch） |
| `app/lib/queries/workouts.ts` | 画面の読み取り |
| `app/api/workouts/sync/route.ts`・`app/api/workouts/[id]/route.ts`・`…/restore/route.ts`・`…/revisions/route.ts` | §5・§7 |
| `app/workouts/page.tsx`・`app/workouts-app.tsx`・`app/workouts-day.tsx`・`app/workouts-edit.tsx`・`app/workouts-stats.tsx`・`app/workouts-exercises.tsx` | §8 |
| `app/lib/access.ts` | `readWorkoutClientIds`・`restrictedPaths` に1行 |
| `tests/workout-stats.test.mjs`・`tests/workout-input.test.mjs`・`tests/workers/workouts.test.ts`・`tests/access.test.mjs` | 計算・検証・同期（新規・rev 一致・ぶつかり・削除・cursor）・トークンの範囲 |
| `docs/api-reference.md`・`docs/routes-and-features.md`・`docs/deployment-and-access.md` | 追記 |

## 10. テストで確かめること

- 計算: アプリの実データ（Mac のバックアップ1件）を入力にして、総ボリューム・セット数・推定1RM・開始・終了がアプリの表示と一致する（バックアップ自体はリポジトリに入れない。数字だけテストに書く）。
- 同期: 新規 → rev 1。同じ内容の再送 → 書かない（ハッシュではなくサーバー側でも内容を比べ、同じなら rev を進めない）。Web で直した後に古い baseRev で送る → ぶつかり・控えが残る・Web の内容が返る。削除 → 印だけ・戻せる。`cursor` より後の Web の変更だけが返る。20件を超えると 413。
- 認証: アプリのトークンで `/api/workouts/sync` は通り、`PUT /api/workouts/:id`・`/api/meals`・`/api/health/daily` は 403。
- 画面: 進行中の記録に「直す」が出ない。409 で入力が消えない。

## 11. 実機で確かめること

- 初回同期で44件が全部届き、Web の数字がアプリと一致する。
- 機内モードで記録 → 戻すと送られる。
- Web で直す → アプリを前面に → 直した内容になる。そのあと Mac の自動復元が走っても戻らない。
- Web で消す → アプリから消える → 自動復元で生き返らない。
- `beginBackgroundTask` の中で送り終わる（ホームに戻ってすぐ）。

## 12. やらないこと（今回）

- Web でワークアウトを新しく作る・コピーする（アプリの「コピーして開始」）。
- Web で種目（テンプレート）を作る・直す・アーカイブする。
- ヘルスケア・日報・モーニングページとのつなぎ（例: 日報の「運動」に筋トレの有無を出す）。データがそろってから別に考える。
- ウォッチ・ウィジェット。

## 13. 作る順番

| 段階 | リポジトリ | 内容 | 終わりの目安 |
| --- | --- | --- | --- |
| W1 | dashboard | テーブル・`workout-stats`・同期 API・トークンの範囲・テスト | テストで同期の約束がすべて通る |
| W2 | dashboard | `/workouts` の履歴・推移・種目タブ（見るだけ） | 手で入れた数件で画面が出る |
| A1 | gym-app | 接続（トークン）・SyncEngine の送る側・同期タブ | 実機から44件が届き、Web で見られる |
| W3 | dashboard | 直す・消す・戻す・控え | Web で直せる |
| A2 | gym-app | 受け取る側（RemoteApplier）・墓標との連携 | Web の修正がアプリに戻る（§11 を全部確かめる） |

W1・W2 と A1 は並べて進められる（約束は §5.2 で決まっている）。W3 は A2 より先に出してよい（アプリに戻るのは A2 から。その間に Web で直した分は、A2 を入れた最初の同期でまとめて届く）。

## 14. 決めること（推奨）

| # | 問い | 推奨 |
| --- | --- | --- |
| 1 | タブの名前と URL | 「筋トレ」・`/workouts` |
| 2 | ぶつかったときにどちらを残すか | Web を残し、アプリの内容は控えに（§5.3） |
| 3 | Web で種目を足す・セットを足すのを許すか | 許す（既にある種目からだけ）。記録の「作成」はさせない |
| 4 | 推移タブの既定の期間 | 3か月 |
| 5 | アプリで「全データを削除」したら dashboard も消すか | 消す（印だけ。Web から戻せる） |
