import { env } from "cloudflare:workers";
import initialWatchList from "../data/initial-watch-list.example.json";
import { canonicalUrl } from "@/app/lib/text";

/** Shape of data/initial-watch-list.json. The tracked example file has an
 *  empty `items` array, which TypeScript would otherwise infer as never[]. */
type SeedItem = {
  contentType: string; creatorName: string; seriesTitle: string; title: string; description: string;
  priority: number | null; status: string; addedOn: string | null; watchedOn: string | null;
  comment: string; sourceSystem: string; externalId: string | null; rawSource: string | null;
  links: Array<{ label: string; url: string; linkType: string }>;
};

/** Manage Asset の資産テーブルの DDL。本番 DB（env.DB）と、ウォレット2（ダミーデータ、
 *  env.DB_WALLET2）の両方に、この同じ文を流す -- 二つの DB の形が
 *  ずれないことを、文を一本にすることで担保する（ensureWallet2Schema() 参照）。
 *  「今すぐ再取得」の依頼（asset_resync_requests）は本番だけのものなので、ここには入れない。 */
export const ASSET_TABLE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS asset_sources (
    id TEXT PRIMARY KEY, source_type TEXT NOT NULL, provider TEXT NOT NULL,
    display_name TEXT NOT NULL, public_address TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1, last_success_at TEXT, created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS asset_sync_runs (
    id TEXT PRIMARY KEY, client_run_id TEXT NOT NULL UNIQUE, client_version TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL, completed_at TEXT, status TEXT NOT NULL,
    source_count INTEGER NOT NULL DEFAULT 0, success_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0, received_at TEXT NOT NULL
  )`,
  // Schema version 19: 「最新の同期」は received_at の新しい順に1行だけ読む。索引が無いと全行を読んで並べ替える
  // (migrations/0022_sync_polling_indexes.sql)。
  "CREATE INDEX IF NOT EXISTS asset_sync_runs_received_idx ON asset_sync_runs(received_at DESC)",
  `CREATE TABLE IF NOT EXISTS asset_snapshots (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, source_id TEXT NOT NULL,
    captured_at TEXT NOT NULL, as_of_date TEXT NOT NULL, total_usd REAL NOT NULL DEFAULT 0,
    total_jpy REAL NOT NULL DEFAULT 0, fx_usdjpy REAL, raw_object_key TEXT,
    raw_sha256 TEXT, raw_size INTEGER, raw_storage_status TEXT NOT NULL DEFAULT 'stored',
    FOREIGN KEY(run_id) REFERENCES asset_sync_runs(id), FOREIGN KEY(source_id) REFERENCES asset_sources(id)
  )`,
  `CREATE TABLE IF NOT EXISTS asset_positions (
    id TEXT PRIMARY KEY, snapshot_id TEXT NOT NULL, symbol TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 0, price_usd REAL, value_usd REAL,
    value_jpy REAL, location_type TEXT NOT NULL DEFAULT '', protocol TEXT NOT NULL DEFAULT '',
    position_type TEXT NOT NULL DEFAULT 'asset', is_debt INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(snapshot_id) REFERENCES asset_snapshots(id) ON DELETE CASCADE
  )`,
  "CREATE INDEX IF NOT EXISTS asset_snapshots_source_date_idx ON asset_snapshots(source_id, as_of_date DESC)",
  // The sync "complete" action counts a single run's snapshots; without this
  // the WHERE run_id=? scans the whole table on every completed sync.
  "CREATE INDEX IF NOT EXISTS asset_snapshots_run_idx ON asset_snapshots(run_id)",
  "CREATE INDEX IF NOT EXISTS asset_positions_snapshot_idx ON asset_positions(snapshot_id)",
  `CREATE TABLE IF NOT EXISTS asset_history_records (
    id TEXT PRIMARY KEY, record_type TEXT NOT NULL, source_id TEXT NOT NULL DEFAULT '',
    as_of_date TEXT NOT NULL, captured_at TEXT NOT NULL, total_usd REAL NOT NULL DEFAULT 0,
    total_jpy REAL NOT NULL DEFAULT 0, fx_usdjpy REAL, payload_json TEXT NOT NULL,
    UNIQUE(record_type, source_id, as_of_date, captured_at)
  )`,
  "CREATE INDEX IF NOT EXISTS asset_history_records_date_idx ON asset_history_records(record_type, as_of_date DESC)",
  `CREATE TABLE IF NOT EXISTS asset_lido_rewards (
    id TEXT PRIMARY KEY, reward_date TEXT NOT NULL, reward_type TEXT NOT NULL DEFAULT 'reward',
    change REAL, change_usd REAL, apr REAL, balance REAL, payload_json TEXT NOT NULL,
    UNIQUE(reward_date, reward_type, change, balance)
  )`,
  "CREATE INDEX IF NOT EXISTS asset_lido_rewards_date_idx ON asset_lido_rewards(reward_date DESC)",
  `CREATE TABLE IF NOT EXISTS asset_fx_rates (
    rate_date TEXT PRIMARY KEY, rate REAL NOT NULL, payload_json TEXT NOT NULL
  )`,
];

/** asset_snapshots の (source_id, as_of_date) の一意制約。同期の upsert がこれを使う。 */
const ASSET_SNAPSHOT_UNIQUE_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS asset_snapshots_source_date_unique ON asset_snapshots(source_id, as_of_date)";

let schemaReady = false;

/** Creates every table and index this app needs, idempotently, on the first
 *  request an isolate serves.
 *
 *  This is the working source of truth for the schema. `migrations/` holds the
 *  SQL that has actually been applied to the production database (tracked in
 *  D1's own d1_migrations table via wrangler's migrations_dir), and the two
 *  must be kept in step by hand: a schema change needs both a migration file
 *  for the existing database and the matching CREATE here for a fresh one.
 *
 *  There used to be a third definition -- a drizzle schema in db/schema.ts --
 *  that nothing read at runtime and that had drifted (it declared indexes,
 *  such as items_creator_idx, that were never created). It was removed rather
 *  than reconciled, since the drizzle ORM was never actually used to query. */
/** テレビ番組の取り込み(source_system = 'tv-program')で、放送日時の列ができる前に入った項目の放送日時を埋める。
 *  日付は追加日(取り込みは放送日を追加日にしていて、本番の全件で external_id 先頭の日付と一致)、
 *  時刻は raw_source(scrape-tv-program の Episode を JSON にしたもの)の broadcast_time
 *  ("HH:MM-HH:MM" か "HH:MM")の開始時刻。raw_source は画面で編集すると消える
 *  (画面が送り返さない)ので、無ければ「内容・メモ」("NHK総合 23:50-00:35" の形)の最初の HH:MM を使う。
 *  どちらからも読めない項目は NULL のまま。aired_at IS NULL だけを書くので、何度流しても同じ。 */
export const TV_PROGRAM_AIRED_AT_BACKFILL = `UPDATE items SET aired_at = added_on || 'T' || COALESCE(
    CASE WHEN json_valid(raw_source) AND substr(json_extract(raw_source, '$.broadcast_time'), 1, 5) GLOB '[0-2][0-9]:[0-5][0-9]'
      THEN substr(json_extract(raw_source, '$.broadcast_time'), 1, 5) END,
    CASE WHEN instr(description, ':') > 2 AND substr(description, instr(description, ':') - 2, 5) GLOB '[0-2][0-9]:[0-5][0-9]'
      THEN substr(description, instr(description, ':') - 2, 5) END)
  WHERE source_system = 'tv-program' AND aired_at IS NULL AND added_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`;

/** Bump whenever the DDL below changes, so existing databases re-run it once.
 *  A database whose schema_meta row already matches skips the whole batch. */
const SCHEMA_VERSION = 41;

/** Reads the recorded schema version. A database that predates schema_meta (or
 *  a brand new one) has no table, and the query fails rather than returning a
 *  row -- treat that as "not provisioned" and fall through to the DDL. */
async function recordedSchemaVersion(db: D1Database = env.DB): Promise<number | null> {
  try {
    const row = (
      await db.prepare("SELECT version FROM schema_meta WHERE id = 1").all<{ version: number }>()
    ).results?.[0];
    return row ? Number(row.version) : null;
  } catch {
    return null;
  }
}

export async function ensureSchema({ seed = true }: { seed?: boolean } = {}) {
  if (schemaReady) return;

  // schemaReady is per-isolate, so without this check every new isolate's
  // first request re-ran ~40 DDL statements against D1 -- all no-ops on an
  // already-provisioned database, but each one still a write query against
  // the daily quota. One cheap single-row read replaces them.
  const recorded = await recordedSchemaVersion();
  if (recorded === SCHEMA_VERSION) {
    schemaReady = true;
    return;
  }
  // データを直す1回限りの処理は、その版をまだ通っていない DB でだけ流す。以前は版を上げるたびに全部が
  // もう一度走っていた（どれも二度目は何も変えないが、テーブルを読み直す分だけ無駄だった）。
  // 版の記録が無い DB（新規、または schema_meta より前のもの）は、すべて流す。
  const needs = (version: number) => recorded === null || recorded < version;

  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS schema_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY, content_type TEXT NOT NULL, creator_name TEXT NOT NULL DEFAULT '',
      series_title TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      priority INTEGER, status TEXT NOT NULL DEFAULT 'backlog', added_on TEXT, watched_on TEXT,
      comment TEXT NOT NULL DEFAULT '', source_system TEXT NOT NULL DEFAULT 'manual', external_id TEXT,
      raw_source TEXT, version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT, thumbnail_url TEXT NOT NULL DEFAULT '', aired_at TEXT,
      CHECK(content_type IN ('text','audio','movie','other')),
      CHECK(status IN ('backlog','in_progress','completed','dropped')),
      CHECK(priority IS NULL OR priority BETWEEN 1 AND 5)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS item_links (
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', url TEXT NOT NULL,
      link_type TEXT NOT NULL DEFAULT 'reference', position INTEGER NOT NULL DEFAULT 0,
      canonical_url TEXT NOT NULL DEFAULT '', FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS import_runs (
      id TEXT PRIMARY KEY, source_name TEXT NOT NULL, total_count INTEGER NOT NULL DEFAULT 0,
      created_count INTEGER NOT NULL DEFAULT 0, updated_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS items_status_idx ON items(status)",
    ),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS items_type_idx ON items(content_type)",
    ),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS items_added_on_idx ON items(added_on)",
    ),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS item_links_item_idx ON item_links(item_id)",
    ),
    // Scoped to (item_id, canonical_url), not canonical_url alone: many
    // different items legitimately share one destination (e.g. every
    // episode of a series linking to the same series-archive page).
    // Verified against production data before adding this -- 0 rows would
    // violate this scope, vs. 159 that would violate a global unique
    // index on canonical_url alone. See Issue #76 and
    // app/lib/watch-list-item-input.ts's normalizeItem(), which now
    // rejects a duplicate within one item's own links before this index
    // would ever have to.
    env.DB.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS item_links_canonical_idx ON item_links(item_id, canonical_url)",
    ),
    env.DB.prepare(
      "CREATE UNIQUE INDEX IF NOT EXISTS items_source_external_idx ON items(source_system, external_id)",
    ),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS text_tube_videos (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, channel_name TEXT NOT NULL DEFAULT '',
      thumbnail_url TEXT NOT NULL DEFAULT '', original_url TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '', detailed_script_object_key TEXT,
      detailed_script_sha256 TEXT, detailed_script_size INTEGER, published_at TEXT,
      view_count INTEGER NOT NULL DEFAULT 0, channel_thumbnail_url TEXT NOT NULL DEFAULT '',
      duration TEXT NOT NULL DEFAULT '', youtube_video_id TEXT, read_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      deleted_at TEXT
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS text_tube_video_revisions (
      id TEXT PRIMARY KEY, video_id TEXT NOT NULL, revision_number INTEGER NOT NULL,
      document_object_key TEXT NOT NULL, document_sha256 TEXT NOT NULL,
      document_size INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
      FOREIGN KEY(video_id) REFERENCES text_tube_videos(id) ON DELETE CASCADE
    )`),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS text_tube_videos_created_idx ON text_tube_videos(created_at DESC)",
    ),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS text_tube_videos_channel_idx ON text_tube_videos(channel_name)",
    ),
    // text_tube_videos_youtube_idx is NOT created here: on an existing
    // database this CREATE TABLE IF NOT EXISTS is a no-op, so an index on
    // youtube_video_id here would run against a table that doesn't have
    // that column yet (it's added by the ALTER below, outside this batch)
    // and fail with "no such column" -- taking every table's DDL in this
    // batch down with it (confirmed against a real pre-this-change local
    // D1: every route started 500ing with exactly that error). Created
    // instead right after the ALTER succeeds, further down.
    // Watch Listに保存されたYouTubeリンクをTextTubeへ自動で取り込む処理
    // (app/lib/text-tube-import.ts) の実行記録。1つのyoutube_video_idに
    // 対して複数行残り得る(失敗後の再試行、削除後の再取り込みなど) --
    // 「今の状態」は最新の1行(updated_at最大)で判断する。UNIQUE制約は
    // 付けない: TextTube側で削除した動画をWatch Listから再取り込みできる
    // ようにするため。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS text_tube_imports (
      id TEXT PRIMARY KEY, youtube_video_id TEXT NOT NULL, item_id TEXT,
      status TEXT NOT NULL, video_id TEXT, attempts INTEGER NOT NULL DEFAULT 1,
      last_error TEXT NOT NULL DEFAULT '', dismissed_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      CHECK(status IN ('running','done','failed'))
    )`),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS text_tube_imports_video_idx ON text_tube_imports(youtube_video_id, updated_at DESC)",
    ),
    // ちきりんオプチャ (schema version 5)。collector/line_openchat が読み取った
    // ノートとコメント。設計は docs/chikirin-openchat.md、同じ内容が
    // migrations/0009_openchat.sql にもある。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS openchat_notes (
      id TEXT PRIMARY KEY, room TEXT NOT NULL, author_name TEXT NOT NULL,
      author_is_target INTEGER NOT NULL DEFAULT 0, program_title TEXT NOT NULL DEFAULT '',
      link_title TEXT NOT NULL DEFAULT '', link_url TEXT NOT NULL DEFAULT '',
      body_text TEXT NOT NULL DEFAULT '', body_complete INTEGER NOT NULL DEFAULT 0,
      posted_at TEXT NOT NULL, posted_at_precision TEXT NOT NULL, posted_at_raw TEXT NOT NULL DEFAULT '',
      comment_count INTEGER NOT NULL DEFAULT 0, target_comment_count INTEGER NOT NULL DEFAULT 0,
      needs_recheck INTEGER NOT NULL DEFAULT 0, first_seen_at TEXT NOT NULL, last_checked_at TEXT NOT NULL,
      deleted_at TEXT, body_edited INTEGER NOT NULL DEFAULT 0,
      CHECK(posted_at_precision IN ('exact','approx_min','approx_hour'))
    )`),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS openchat_notes_target_idx ON openchat_notes(room, posted_at DESC) WHERE deleted_at IS NULL AND (author_is_target = 1 OR target_comment_count > 0)",
    ),
    // 一覧は全スレッドを出すので、絞り込みなし(kind=all)でも使えるインデックス(schema version 8)。
    // 同じ内容が migrations/0012_openchat_notes_all_idx.sql にもある。
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS openchat_notes_room_posted_idx ON openchat_notes(room, posted_at DESC) WHERE deleted_at IS NULL",
    ),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS openchat_comments (
      id TEXT PRIMARY KEY, note_id TEXT NOT NULL, ordinal INTEGER NOT NULL, author_name TEXT NOT NULL,
      is_target INTEGER NOT NULL DEFAULT 0, body_text TEXT NOT NULL,
      posted_at TEXT NOT NULL, posted_at_precision TEXT NOT NULL, posted_at_raw TEXT NOT NULL DEFAULT '',
      ocr_min_confidence REAL, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, deleted_at TEXT,
      body_edited INTEGER NOT NULL DEFAULT 0,
      CHECK(posted_at_precision IN ('exact','approx_min','approx_hour'))
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS openchat_comments_note_idx ON openchat_comments(note_id, ordinal)"),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS openchat_comments_target_idx ON openchat_comments(note_id, posted_at) WHERE is_target = 1 AND deleted_at IS NULL",
    ),
    // 人が後から編集する情報 (schema version 6)。同期で上書きされないよう、別のテーブルにする。
    // 同じ内容が migrations/0010_openchat_note_meta.sql にもある。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS openchat_note_meta (
      note_id TEXT PRIMARY KEY REFERENCES openchat_notes(id) ON DELETE CASCADE,
      broadcaster TEXT NOT NULL DEFAULT '', program_name TEXT NOT NULL DEFAULT '', episode_title TEXT NOT NULL DEFAULT '',
      links_json TEXT NOT NULL DEFAULT '[]', autofill_error TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
    )`),
    // 一覧のサムネイル(schema version 9)。放送情報の保存時に取得する。source_url は画像を探したリンク。
    // 同じ内容が migrations/0013_openchat_note_thumbnails.sql にもある。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS openchat_note_thumbnails (
      note_id TEXT PRIMARY KEY, source_url TEXT NOT NULL, thumbnail_url TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS openchat_sync_runs (
      id TEXT PRIMARY KEY, client_run_id TEXT NOT NULL UNIQUE, client_version TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL, completed_at TEXT, status TEXT NOT NULL,
      notes_scanned INTEGER NOT NULL DEFAULT 0, notes_opened INTEGER NOT NULL DEFAULT 0,
      comments_new INTEGER NOT NULL DEFAULT 0, target_comments_new INTEGER NOT NULL DEFAULT 0,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      CHECK(status IN ('started','success','partial','failed','aborted'))
    )`),
    // ポータルの「データ更新」画面から押す「今すぐ再取得」依頼。Mac側collectorが
    // 自身の60秒ごとのlaunchdティックでこの未処理行の有無を確認し、見つけたら
    // 全sourceを再取得してfulfilled_atを立てる。ポータル自身はAPIキーを持たない
    // ため、ここに書けるのは「依頼した事実」だけ。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS asset_resync_requests (
      id TEXT PRIMARY KEY, requested_at TEXT NOT NULL, fulfilled_at TEXT
    )`),
    // Schema version 19: collector が60秒ごとに読むのは未処理の依頼だけ。済んだ依頼が増えても読む行が増えないよう、
    // 未処理の行だけの索引にする(migrations/0022_sync_polling_indexes.sql)。
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS asset_resync_requests_pending_idx ON asset_resync_requests(requested_at DESC) WHERE fulfilled_at IS NULL",
    ),
    // 作業日報の取り込み(schema version 13、docs/daily-report-ingest-design.md §3)。原本は markdown 列に置き、
    // 正規化とタグのテーブルは取り込みのたびにその日付の分を作り直す。同じ内容が migrations/0017_daily_reports.sql にもある。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_reports (
      report_date TEXT PRIMARY KEY, markdown TEXT NOT NULL, sha256 TEXT NOT NULL,
      record_start TEXT, record_end TEXT, recorded_minutes INTEGER, capture_count INTEGER,
      capture_count_is_min INTEGER NOT NULL DEFAULT 0, gap_minutes INTEGER NOT NULL DEFAULT 0,
      parser_version INTEGER NOT NULL, parse_status TEXT NOT NULL, parse_warnings TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      CHECK(parse_status IN ('ok','partial','failed'))
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_revisions (
      report_date TEXT NOT NULL, revision_number INTEGER NOT NULL, markdown TEXT NOT NULL, sha256 TEXT NOT NULL,
      replaced_at TEXT NOT NULL, PRIMARY KEY (report_date, revision_number)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_work_items (
      report_date TEXT NOT NULL, position INTEGER NOT NULL, category_position INTEGER NOT NULL,
      category TEXT NOT NULL DEFAULT '', item_position INTEGER NOT NULL, text TEXT NOT NULL,
      PRIMARY KEY (report_date, position)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_app_usage (
      report_date TEXT NOT NULL, position INTEGER NOT NULL, app_name TEXT NOT NULL, app_key TEXT NOT NULL,
      usage_count INTEGER, usage_count_raw TEXT NOT NULL DEFAULT '', usage_is_min INTEGER NOT NULL DEFAULT 0,
      purpose TEXT NOT NULL DEFAULT '', PRIMARY KEY (report_date, position)
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS daily_report_app_usage_key_idx ON daily_report_app_usage(app_key, report_date)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_time_blocks (
      report_date TEXT NOT NULL, position INTEGER NOT NULL, start_minute INTEGER, end_minute INTEGER,
      activity TEXT NOT NULL, duration_minutes INTEGER, is_gap INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (report_date, position)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_notes (
      report_date TEXT NOT NULL, position INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (report_date, position)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_item_tags (
      report_date TEXT NOT NULL, source TEXT NOT NULL, position INTEGER NOT NULL, tag TEXT NOT NULL,
      PRIMARY KEY (report_date, source, position, tag), CHECK(source IN ('work','time'))
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS daily_report_item_tags_tag_idx ON daily_report_item_tags(tag, report_date)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_tag_days (
      report_date TEXT NOT NULL, tag TEXT NOT NULL, minutes INTEGER NOT NULL DEFAULT 0,
      work_item_count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (report_date, tag)
    )`),
    // モーニングページ(schema version 23、migrations/0024_morning_pages.sql)。1ページ1行で、ヘッダーの表と、取り出した
    // 「昨日のこと・今日の予定・気になったこと」(JSON配列)だけを置く。本文は置かない。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS morning_pages (
      page_date TEXT PRIMARY KEY, started_at TEXT, ended_at TEXT, minutes INTEGER,
      place TEXT NOT NULL DEFAULT '', chars INTEGER,
      yesterday TEXT NOT NULL DEFAULT '[]', plan TEXT NOT NULL DEFAULT '[]', notes TEXT NOT NULL DEFAULT '[]',
      extracted INTEGER NOT NULL DEFAULT 0, content_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`),
    // 作業日報の週次・月次サマリ(schema version 14、docs/daily-report-ingest-design.md §10)。原本をそのまま置き、
    // 解析・タグ付けはしない。同じ内容が migrations/0018_daily_report_summaries.sql にもある。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS daily_report_summaries (
      kind TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL, markdown TEXT NOT NULL,
      sha256 TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (kind, period_start), CHECK(kind IN ('week','month'))
    )`),
    // Manage Asset の資産テーブル（ASSET_TABLE_DDL、ウォレット2の DB にも同じものを作る）。
    ...ASSET_TABLE_DDL.map((sql) => env.DB.prepare(sql)),
    // ポータルの設定（schema version 17）。今は Manage Asset が既定で表示するウォレット
    // （"manage_asset_wallet"）だけ。同じ内容が migrations/0021_portal_settings.sql にもある。
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS portal_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS storage_objects (
      object_key TEXT PRIMARY KEY, category TEXT NOT NULL, size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL, content_type TEXT NOT NULL, created_at TEXT NOT NULL,
      expires_at TEXT, deleted_at TEXT
    )`),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS storage_objects_category_idx ON storage_objects(category, created_at DESC)",
    ),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS storage_usage_daily (
      usage_date TEXT PRIMARY KEY, object_count INTEGER NOT NULL DEFAULT 0,
      payload_bytes INTEGER NOT NULL DEFAULT 0, class_a_estimate INTEGER NOT NULL DEFAULT 0,
      class_b_estimate INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'ledger',
      updated_at TEXT NOT NULL
    )`),
    // テーブルごとの容量の概算(1日1回。app/lib/d1-table-usage.ts、migration 0020)
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS d1_table_usage_daily (
      usage_date TEXT NOT NULL, table_name TEXT NOT NULL, row_count INTEGER NOT NULL DEFAULT 0,
      payload_bytes INTEGER NOT NULL DEFAULT 0, measured_at TEXT NOT NULL,
      PRIMARY KEY (usage_date, table_name)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS text_tube_api_usage (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, operation TEXT NOT NULL,
      http_status INTEGER NOT NULL, credits INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`),
    env.DB.prepare(
      "CREATE INDEX IF NOT EXISTS text_tube_api_usage_created_idx ON text_tube_api_usage(provider, created_at DESC)",
    ),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS todo_boards (id TEXT PRIMARY KEY, name TEXT NOT NULL, timezone TEXT NOT NULL DEFAULT 'Asia/Bangkok', created_at TEXT NOT NULL, archived_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS todo_columns (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, position INTEGER NOT NULL, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS todo_routines (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', priority INTEGER, schedule_type TEXT NOT NULL, weekdays TEXT NOT NULL DEFAULT '', default_column_id TEXT NOT NULL, default_due_time TEXT, active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS todo_tasks (id TEXT PRIMARY KEY, board_id TEXT NOT NULL, column_id TEXT NOT NULL, routine_id TEXT, occurrence_date TEXT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', priority INTEGER, due_time TEXT, position INTEGER NOT NULL, completed_at TEXT, skipped_at TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, UNIQUE(routine_id, occurrence_date))`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS todo_task_events (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, event_type TEXT NOT NULL, from_column_id TEXT, to_column_id TEXT, occurred_at TEXT NOT NULL)`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS todo_columns_board_position_idx ON todo_columns(board_id, position)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS todo_routines_board_active_idx ON todo_routines(board_id, active)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS todo_tasks_board_date_column_position_idx ON todo_tasks(board_id, occurrence_date, column_id, position)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS todo_task_events_task_idx ON todo_task_events(task_id, occurred_at)"),
  ]);
  await env.DB.prepare("ALTER TABLE todo_routines ADD COLUMN default_due_time TEXT").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE openchat_note_meta ADD COLUMN program_name TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 22: 作業日報の6節目「予定と振り返り」(モーニングページから書き足す)の本文(migrations/0023_daily_report_reflection.sql)。
  // 6節目が無い日報は空文字。既存の日報には6節目が無いので、作り直し(再解析)は要らない。
  await env.DB.prepare("ALTER TABLE daily_reports ADD COLUMN reflection TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 24: モーニングページのヘッダー「服装」の上・中・下の品名とブランド(migrations/0025_morning_page_outfit.sql)。
  // 無いページは空文字。
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN outfit_top TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN outfit_top_brand TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN outfit_middle TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN outfit_middle_brand TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN outfit_bottom TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN outfit_bottom_brand TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 25: モーニングページの習慣(ヘッダーの累計)と飲酒日(migrations/0026_morning_page_habits.sql)。
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS morning_page_habits (
    page_date TEXT NOT NULL, habit TEXT NOT NULL, total INTEGER NOT NULL, streak INTEGER, PRIMARY KEY (page_date, habit)
  )`).run();
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN drinking_status TEXT").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN drinking_note TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 41: 服装だけを書いた日の印(migrations/0044_morning_outfit_only.sql)。1なら服装タブだけに出す。
  await env.DB.prepare("ALTER TABLE morning_pages ADD COLUMN outfit_only INTEGER NOT NULL DEFAULT 0").run().catch(() => {});
  // Schema version 26: モーニングページを書かなかった日の飲酒(migrations/0027_morning_drinking_days.sql)。
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS morning_drinking_days (
    page_date TEXT PRIMARY KEY, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
  )`).run();
  // Schema version 27: 画面で手で直した飲酒日(migrations/0028_morning_drinking_manual.sql)。自動の判定とは別に持ち、画面では優先する。
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS morning_drinking_manual (
    page_date TEXT PRIMARY KEY, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
  )`).run();
  // Schema version 37: 画面で手で直した服装(migrations/0040_morning_outfit_manual.sql)。送られた値とは別に持ち、画面では優先する。
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS morning_outfit_manual (
    page_date TEXT NOT NULL, layer TEXT NOT NULL, item TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
    PRIMARY KEY (page_date, layer)
  )`).run();
  // Schema version 28: 食事記録(migrations/0029_meals.sql、docs/meal-log-design.md)。写真は R2、ここには行だけを置く。
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meals (
      id TEXT PRIMARY KEY, eaten_at TEXT NOT NULL, day TEXT NOT NULL,
      meal_type TEXT NOT NULL CHECK(meal_type IN ('breakfast','lunch','dinner','snack')),
      place_kind TEXT NOT NULL DEFAULT 'home' CHECK(place_kind IN ('home','out')),
      place_name TEXT NOT NULL DEFAULT '', place_url TEXT NOT NULL DEFAULT '', analysis_notes TEXT NOT NULL DEFAULT '{}', analysis_answers TEXT NOT NULL DEFAULT '[]', place_lat REAL, place_lng REAL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','analyzing','ready','failed','confirmed')),
      error TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', totals TEXT NOT NULL DEFAULT '{}', claimed_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, client_request_id TEXT
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS meals_day_idx ON meals(day, eaten_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS meals_status_idx ON meals(status, eaten_at)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meal_photos (
      id TEXT PRIMARY KEY, meal_id TEXT NOT NULL, position INTEGER NOT NULL, r2_key TEXT NOT NULL,
      content_type TEXT NOT NULL, bytes INTEGER NOT NULL, taken_at TEXT
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS meal_photos_meal_idx ON meal_photos(meal_id, position)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meal_items (
      id TEXT PRIMARY KEY, meal_id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL, name_th TEXT NOT NULL DEFAULT '',
      grams REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'estimate' CHECK(source IN ('label','official','my_food','estimate','manual')),
      confidence REAL, portion_note TEXT NOT NULL DEFAULT '', per100 TEXT NOT NULL, nutrients TEXT NOT NULL, ingredients TEXT NOT NULL DEFAULT '[]', detail TEXT NOT NULL DEFAULT '{}'
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS meal_items_meal_idx ON meal_items(meal_id, position)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meal_analyses (
      id TEXT PRIMARY KEY, meal_id TEXT NOT NULL, status TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', seconds REAL,
      error TEXT NOT NULL DEFAULT '', raw TEXT NOT NULL DEFAULT '', prompt_version TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS meal_analyses_meal_idx ON meal_analyses(meal_id, created_at)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS food_composition (
      food_code TEXT PRIMARY KEY, name TEXT NOT NULL,
      kcal REAL NOT NULL DEFAULT 0, protein REAL NOT NULL DEFAULT 0, fat REAL NOT NULL DEFAULT 0, carbs REAL NOT NULL DEFAULT 0,
      sugar REAL NOT NULL DEFAULT 0, fiber REAL NOT NULL DEFAULT 0, salt REAL NOT NULL DEFAULT 0,
      vit_a REAL NOT NULL DEFAULT 0, vit_b1 REAL NOT NULL DEFAULT 0, vit_b2 REAL NOT NULL DEFAULT 0, vit_b6 REAL NOT NULL DEFAULT 0,
      vit_b12 REAL NOT NULL DEFAULT 0, vit_c REAL NOT NULL DEFAULT 0, vit_d REAL NOT NULL DEFAULT 0, vit_e REAL NOT NULL DEFAULT 0,
      potassium REAL NOT NULL DEFAULT 0, calcium REAL NOT NULL DEFAULT 0, magnesium REAL NOT NULL DEFAULT 0, iron REAL NOT NULL DEFAULT 0,
      phosphorus REAL NOT NULL DEFAULT 0, zinc REAL NOT NULL DEFAULT 0, folate REAL NOT NULL DEFAULT 0, cholesterol REAL NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'mext', note TEXT NOT NULL DEFAULT ''
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS my_menus (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      meal_type TEXT NOT NULL DEFAULT '' CHECK(meal_type IN ('','breakfast','lunch','dinner','snack')),
      items TEXT NOT NULL DEFAULT '[]', use_count INTEGER NOT NULL DEFAULT 0, last_used_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS my_menus_order_idx ON my_menus(deleted_at, meal_type, use_count)"),
  ]);
  // Schema version 34: 食事の目標・体重の記録・栄養素4つ(migrations/0035〜0037、docs/meal-next-design.md)。
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meal_targets (
      id TEXT PRIMARY KEY, effective_from TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('calc','manual')),
      profile TEXT NOT NULL DEFAULT '{}', kcal REAL NOT NULL, pfc TEXT NOT NULL, overrides TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
    )`),
    env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS meal_targets_from_idx ON meal_targets(effective_from)"),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS body_logs (
      day TEXT PRIMARY KEY, weight_kg REAL NOT NULL, body_fat_pct REAL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`),
  ]);
  for (const column of ["phosphorus", "zinc", "folate", "cholesterol"]) {
    await env.DB.prepare(`ALTER TABLE food_composition ADD COLUMN ${column} REAL NOT NULL DEFAULT 0`).run().catch(() => {});
  }
  // Schema version 35: iPhone アプリの再送で二重に記録しないためのキーと、成分表の版(migrations/0038_meal_app.sql)。
  await env.DB.prepare("ALTER TABLE meals ADD COLUMN client_request_id TEXT").run().catch(() => {});
  await env.DB.batch([
    env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS meals_client_request_idx ON meals(client_request_id) WHERE client_request_id IS NOT NULL"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS meal_food_revision (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL)"),
  ]);
  // Schema version 40: 筋トレ記録(migrations/0043_workouts.sql、docs/workout-log-design.md)。
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS workout_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  muscle_group TEXT NOT NULL DEFAULT '',
  is_custom INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  exercise_key TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS workouts (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0,
  edited_start_at TEXT,
  edited_end_at TEXT,
  start_at TEXT,
  end_at TEXT,
  training_sec INTEGER,
  exercise_count INTEGER NOT NULL DEFAULT 0,
  set_count INTEGER NOT NULL DEFAULT 0,
  rep_count INTEGER NOT NULL DEFAULT 0,
  volume_kg REAL NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 1,
  seq INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT 'app',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS workouts_day_idx ON workouts(day) WHERE deleted_at IS NULL`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS workouts_seq_idx ON workouts(seq)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS workout_exercises (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  template_id TEXT,
  exercise_key TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  sets TEXT NOT NULL DEFAULT '[]',
  day TEXT NOT NULL,
  set_count INTEGER NOT NULL DEFAULT 0,
  volume_kg REAL NOT NULL DEFAULT 0,
  max_weight_kg REAL NOT NULL DEFAULT 0,
  best_e1rm_epley REAL,
  best_e1rm_oconner REAL,
  best_bw_reps INTEGER
)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS workout_exercises_workout_idx ON workout_exercises(workout_id, position)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS workout_exercises_key_idx ON workout_exercises(exercise_key, day)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS workout_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workout_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL
)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS workout_revisions_workout_idx ON workout_revisions(workout_id, id)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS workout_sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`),
    env.DB.prepare("INSERT OR IGNORE INTO workout_sync_meta (key, value) VALUES ('seq', '0')"),
  ]);
  // Schema version 39: ヘルスケア(migrations/0042_health.sql、docs/health-shortcut.md)。
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS health_daily (
      day TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (day, metric)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS health_sleep (
      day TEXT PRIMARY KEY, start_at TEXT NOT NULL, end_at TEXT NOT NULL, asleep_min INTEGER NOT NULL,
      in_bed_min INTEGER, core_min INTEGER, deep_min INTEGER, rem_min INTEGER, awake_min INTEGER, updated_at TEXT NOT NULL
    )`),
  ]);
  // Schema version 38: 「確かめたいこと」への本人の答え(migrations/0041_meal_analysis_answers.sql)。メモとは別に持ち、解析し直すときに渡す。
  await env.DB.prepare("ALTER TABLE meals ADD COLUMN analysis_answers TEXT NOT NULL DEFAULT '[]'").run().catch(() => {});
  // Schema version 36: 品目の代表の画像と、名前で写真を探す索引(migrations/0039_meal_item_images.sql)。
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS meal_item_images (
      name TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, r2_key TEXT NOT NULL, bytes INTEGER NOT NULL, updated_at TEXT NOT NULL
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS meal_items_name_idx ON meal_items(name)"),
  ]);
  // Schema version 33: 料理(my_dishes)は使わないことにした(migrations/0034_drop_meal_dishes.sql)。
  if (needs(33)) await env.DB.prepare("DROP TABLE IF EXISTS my_dishes").run();
  // Schema version 29: 食事のお店の地図リンク(migrations/0030_meal_place_url.sql)。既にある DB は ALTER で足す(あれば何もしない)。
  await env.DB.prepare("ALTER TABLE meals ADD COLUMN place_url TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 30: 食事の解析の補足(migrations/0031_meal_analysis_notes.sql、docs/meal-analysis-prompt.md)。
  await env.DB.prepare("ALTER TABLE meals ADD COLUMN analysis_notes TEXT NOT NULL DEFAULT '{}'").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE meal_items ADD COLUMN detail TEXT NOT NULL DEFAULT '{}'").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE meal_analyses ADD COLUMN prompt_version TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 31: マイメニューと、自分の食品の出典メモ(migrations/0032_meal_my_menus.sql)。my_menus は上の CREATE で作る。
  await env.DB.prepare("ALTER TABLE food_composition ADD COLUMN note TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 15: 放送情報の自動入力で読めなかった理由(migrations/0019_openchat_autofill_error.sql)。
  await env.DB.prepare("ALTER TABLE openchat_note_meta ADD COLUMN autofill_error TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 10: 手で直した本文は同期で上書きしない(migrations/0014_openchat_body_edited.sql)。
  await env.DB.prepare("ALTER TABLE openchat_notes ADD COLUMN body_edited INTEGER NOT NULL DEFAULT 0").run().catch(() => {});
  await env.DB.prepare("ALTER TABLE openchat_comments ADD COLUMN body_edited INTEGER NOT NULL DEFAULT 0").run().catch(() => {});
  // Schema version 11: リンクカードの題名のOCR(link_title)は使わない(同期でも空で持つ。app/api/openchat/sync/route.ts)。
  // 顔アイコンの誤読(「あききます。」など)が入っていたので、残っている値を1回だけ空にする(migrations/0015_openchat_clear_link_title.sql)。
  if (needs(11)) await env.DB.prepare("UPDATE openchat_notes SET link_title = '' WHERE link_title <> ''").run();
  // Schema version 3. SQLite has no ADD COLUMN IF NOT EXISTS, so a database that
  // already has the column (a fresh one, from the CREATE above) throws and the
  // error is the expected "nothing to do".
  await env.DB.prepare("ALTER TABLE items ADD COLUMN thumbnail_url TEXT NOT NULL DEFAULT ''").run().catch(() => {});
  // Schema version 18: 放送日時(日本時間 "YYYY-MM-DDTHH:MM")。一覧は同じ追加日の中でこの順に並ぶ
  // (app/lib/watch-list-query.ts の ITEMS_ORDER_BY)。thumbnail_url と同じ理由でマイグレーションファイルは作らない。
  await env.DB.prepare("ALTER TABLE items ADD COLUMN aired_at TEXT").run().catch(() => {});
  if (needs(18)) await env.DB.prepare(TV_PROGRAM_AIRED_AT_BACKFILL).run();
  // Schema version 4. app/lib/text-tube-import.ts matches a Watch List
  // YouTube link to an already-imported video by this column, so an
  // existing database needs it backfilled once, not just created empty on
  // new rows. This app always writes original_url as exactly
  // "https://www.youtube.com/watch?v=<11-char id>" (see
  // app/lib/youtube-video-fetch.ts), so a fixed-offset substr() after "v="
  // is reliable here -- unlike the general-purpose parsing
  // youTubeVideoId() does for arbitrary user input elsewhere.
  await env.DB.prepare("ALTER TABLE text_tube_videos ADD COLUMN youtube_video_id TEXT").run().catch(() => {});
  // Schema version 21: 読み終えた日時(ISO)。NULL は未読。一覧の「未読のみ」と記事の「読了」が使う。
  // youtube_video_id と同じ理由でマイグレーションファイルは作らない(tests/schema-parity.test.mjs の KNOWN_GAPS)。
  await env.DB.prepare("ALTER TABLE text_tube_videos ADD COLUMN read_at TEXT").run().catch(() => {});
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS text_tube_videos_youtube_idx ON text_tube_videos(youtube_video_id)",
  ).run().catch(() => {});
  // Schema version 20 でもう一度流す: 手で追加した動画（POST /api/text-tube/videos）はこの列を入れていなかった。
  if (needs(20)) await env.DB.prepare(
    "UPDATE text_tube_videos SET youtube_video_id = substr(original_url, instr(original_url, 'v=') + 2, 11) WHERE youtube_video_id IS NULL AND original_url LIKE '%watch?v=%'",
  ).run().catch(() => {});
  // One snapshot per source and date. The collector syncs 8-20 times a day and
  // both readers only ever use the newest row per source and date, so appending
  // the rest only grew the table that every request scans. The sync route's
  // upsert targets this constraint, which also makes a retried (non-idempotent)
  // sync POST unable to duplicate a snapshot.
  //
  // Deliberately outside the batch above and tolerant of failure: an existing
  // database must run migrations/0004_dedupe_asset_snapshots.sql first,
  // and creating this index fails while duplicates remain. Inside the batch that
  // failure would take every table's DDL -- and so every route -- down with it.
  // Out here, a database that has not been migrated yet only fails the sync
  // upsert, which is the one thing that actually needs the constraint.
  await env.DB.prepare(ASSET_SNAPSHOT_UNIQUE_INDEX).run().catch(() => {});
  const countResult = seed
    ? await env.DB.prepare("SELECT COUNT(*) AS count FROM items").all<{
        count: number;
      }>()
    : null;
  if (seed && Number(countResult?.results?.[0]?.count ?? 0) === 0) {
    const now = new Date().toISOString();
    const statements: D1PreparedStatement[] = [];
    for (const seed of initialWatchList.items as SeedItem[]) {
      const id = crypto.randomUUID();
      statements.push(
        env.DB.prepare(
          "INSERT INTO items (id,content_type,creator_name,series_title,title,description,priority,status,added_on,watched_on,comment,source_system,external_id,raw_source,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)",
        ).bind(
          id,
          seed.contentType,
          seed.creatorName,
          seed.seriesTitle,
          seed.title,
          seed.description,
          seed.priority,
          seed.status,
          seed.addedOn,
          seed.watchedOn,
          seed.comment,
          seed.sourceSystem,
          seed.externalId,
          seed.rawSource,
          now,
          now,
        ),
      );
      for (const [position, link] of seed.links.entries()) {
        // Same canonicalUrl() the API routes use, so a seeded link and one
        // added later through /api/items dedupe alike on
        // item_links_canonical_idx (per item_id, not global -- Issue #76).
        statements.push(
          env.DB.prepare(
            "INSERT INTO item_links (id,item_id,label,url,link_type,position,canonical_url) VALUES (?,?,?,?,?,?,?)",
          ).bind(
            crypto.randomUUID(),
            id,
            link.label,
            link.url,
            link.linkType,
            position,
            canonicalUrl(link.url),
          ),
        );
      }
    }
    for (let start = 0; start < statements.length; start += 50)
      await env.DB.batch(statements.slice(start, start + 50));
  }
  // Only after the DDL (and any seeding) succeeded, so a run that failed
  // partway is retried by the next request rather than marked done.
  await env.DB.prepare(
    "INSERT INTO schema_meta (id, version) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET version = excluded.version",
  ).bind(SCHEMA_VERSION).run();
  schemaReady = true;
}

let wallet2SchemaReady = false;

/** ウォレット2（ダミーデータ、env.DB_WALLET2）に、本番と同じ資産テーブルを作る。
 *
 *  本番 DB の ensureSchema() と同じ ASSET_TABLE_DDL を流すので、二つの DB の資産テーブルは
 *  いつも同じ形になる。migrations/ は本番 DB 用（作業日報やオプチャのテーブルも作る）なので、
 *  ウォレット2には適用しない。資産テーブルを ALTER で変えるときは、ここにも同じ ALTER を足す。
 *  版は本番と同じ SCHEMA_VERSION を使う（上がるたびに、ここも一度だけ流し直す）。 */
export async function ensureWallet2Schema() {
  if (wallet2SchemaReady) return;
  const db = env.DB_WALLET2;
  if ((await recordedSchemaVersion(db)) === SCHEMA_VERSION) {
    wallet2SchemaReady = true;
    return;
  }
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS schema_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL
    )`),
    ...ASSET_TABLE_DDL.map((sql) => db.prepare(sql)),
  ]);
  await db.prepare(ASSET_SNAPSHOT_UNIQUE_INDEX).run();
  await db.prepare(
    "INSERT INTO schema_meta (id, version) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET version = excluded.version",
  ).bind(SCHEMA_VERSION).run();
  wallet2SchemaReady = true;
}
