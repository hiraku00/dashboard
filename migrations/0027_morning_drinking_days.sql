-- モーニングページを書かなかった日の飲酒。翌朝のページに「昨日は飲んだ」と書かれていても、その日のページの行が無いので、ここに置く。
-- auto-daily-report が { date, pageWritten: false, drinking } で送る。ページの行(morning_pages)ではないので、書いた日・ページ数・
-- 平均・場所・習慣には数えない。その日のページが後から送られたら、飲酒の値を morning_pages の行へ移してここの行を消す。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 26)にもある。
CREATE TABLE IF NOT EXISTS morning_drinking_days (
  page_date TEXT PRIMARY KEY, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
);
