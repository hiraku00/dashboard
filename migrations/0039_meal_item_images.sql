-- 品目の代表の画像と、名前で写真を探す索引(schema version 36)。同じ内容が db/index.ts の ensureSchema() にもある。
-- meal_item_images: 本人が差し替えた、品目の名前ごとの画像(履歴の一覧に出す。過去の食事の写真は変えない)。
CREATE TABLE IF NOT EXISTS meal_item_images (
  name TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, r2_key TEXT NOT NULL, bytes INTEGER NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS meal_items_name_idx ON meal_items(name);
