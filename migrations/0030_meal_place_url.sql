-- 食事のお店の地図リンク(Google マップの共有リンクなど)。家の食事と、リンクを貼らなかった外食は空文字。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 29)にもある。
ALTER TABLE meals ADD COLUMN place_url TEXT NOT NULL DEFAULT '';
