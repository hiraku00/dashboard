-- マイメニュー(よく食べる食事の定番セット)と、自分の食品の出典メモ。同じ内容が db/index.ts の ensureSchema()(schema version 31)にもある。
-- my_menus.items: 食材の並び(JSON。[{ foodCode, label, grams }])。栄養は、記録のたびに food_composition の値から計算する。
-- my_menus.meal_type: 主に食べる食事('' ならどれでも)。記録の画面で、時間帯に合うメニューを先に出す。
-- food_composition.note: 自分で足した食品(source = 'custom')の出典・前提(「ボトルの表示 100gあたり」など)。
CREATE TABLE IF NOT EXISTS my_menus (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  meal_type TEXT NOT NULL DEFAULT '' CHECK(meal_type IN ('','breakfast','lunch','dinner','snack')),
  items TEXT NOT NULL DEFAULT '[]',
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS my_menus_order_idx ON my_menus(deleted_at, meal_type, use_count);
ALTER TABLE food_composition ADD COLUMN note TEXT NOT NULL DEFAULT '';
