-- 画面で手で直した服装(上・中・下の段ごと)。送られた値(morning_pages の outfit_*)とは別に持ち、画面と集計ではこちらを優先する。
-- auto-daily-report の送り直しでは書き換えない。行があれば、品名・ブランドが空でもその値(段を消した)を使う。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 37)にもある。
CREATE TABLE IF NOT EXISTS morning_outfit_manual (
  page_date TEXT NOT NULL, layer TEXT NOT NULL, item TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
  PRIMARY KEY (page_date, layer)
);
