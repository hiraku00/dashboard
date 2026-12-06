-- ヘルスケア(iPhone のショートカットから1日1回届く、docs/health-shortcut.md)。同じ内容が db/index.ts の ensureSchema()(schema version 39)にもある。
-- 1日1つの数値(歩数・距離・活動の消費カロリー・安静時心拍・HRV)は1項目1行。体重・体脂肪率は body_logs(食事と共通)に書く。
CREATE TABLE IF NOT EXISTS health_daily (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  value REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, metric)
);
-- 睡眠は、起きた日ごとに1晩。寝ついた・起きた時刻はショートカットが送った時差のまま(ISO)。
CREATE TABLE IF NOT EXISTS health_sleep (
  day TEXT PRIMARY KEY,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  asleep_min INTEGER NOT NULL,
  in_bed_min INTEGER,
  core_min INTEGER,
  deep_min INTEGER,
  rem_min INTEGER,
  awake_min INTEGER,
  updated_at TEXT NOT NULL
);
