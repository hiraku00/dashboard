-- 体重・体脂肪率の記録(1日1件)。同じ内容が db/index.ts の ensureSchema()(schema version 34)にもある。docs/meal-next-design.md §8。
CREATE TABLE IF NOT EXISTS body_logs (
  day TEXT PRIMARY KEY,
  weight_kg REAL NOT NULL,
  body_fat_pct REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
