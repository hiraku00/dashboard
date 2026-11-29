-- 画面で手で直した飲酒日。自動の判定(morning_pages.drinking_status / morning_drinking_days)とは別に持ち、画面ではこちらを優先する。
-- 自動の判定の送り直しでは書き換えない(上書きするのは、画面の編集 PUT /api/morning-pages/drinking/:date と、
-- auto-daily-report が drinking に manual: true を付けて送ったときだけ)。ページの有無にかかわらず、日付ごとに1行。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 27)にもある。
CREATE TABLE IF NOT EXISTS morning_drinking_manual (
  page_date TEXT PRIMARY KEY, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
);
