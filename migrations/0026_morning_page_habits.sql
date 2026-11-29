-- モーニングページのヘッダーの累計「◯日目」から取った習慣(github_push / news / english / reading / electric / workout / morning_page)と、
-- 本文から判定した飲酒日。auto-daily-report の morning_pages.py が送る。
-- 習慣は1ページ×習慣ごとに1行(total=ヘッダーの累計、streak=先頭の連続日数で無ければ NULL)。
-- 飲酒は drinking_status('yes'/'no'、判定できない日は NULL)と根拠メモ。status はそのページの日付自体の飲酒。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 25)にもある。
CREATE TABLE IF NOT EXISTS morning_page_habits (
  page_date TEXT NOT NULL, habit TEXT NOT NULL, total INTEGER NOT NULL, streak INTEGER,
  PRIMARY KEY (page_date, habit)
);
ALTER TABLE morning_pages ADD COLUMN drinking_status TEXT;
ALTER TABLE morning_pages ADD COLUMN drinking_note TEXT NOT NULL DEFAULT '';
