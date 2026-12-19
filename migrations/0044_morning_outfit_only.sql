-- 服装だけを書いた日(ヘッダーの時間・場所が空のまま、服装の欄だけ埋めたページ)の印。
-- 1なら、画面の「書いた日」の数・カレンダー・内容・場所・習慣には入れず、服装タブだけに出す。
-- 送られていない日・普通のページは0。auto-daily-report が {outfitOnly: true} で送る。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 41)にもある。
ALTER TABLE morning_pages ADD COLUMN outfit_only INTEGER NOT NULL DEFAULT 0;
