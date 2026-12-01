-- 食事記録(/meals。docs/meal-log-design.md)。写真は R2(storage_objects、category = 'meal-photo')、ここには行だけを置く。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 28)にもある。
-- 栄養は19項目(app/lib/meal-nutrients.ts の NUTRIENTS)。meal_items.per100(100gあたり)に g を掛けた値が nutrients、
-- その合計が meals.totals(どちらも JSON。キーは food_composition の列名と同じ)。
CREATE TABLE IF NOT EXISTS meals (
  id TEXT PRIMARY KEY,
  eaten_at TEXT NOT NULL,
  day TEXT NOT NULL,
  meal_type TEXT NOT NULL CHECK(meal_type IN ('breakfast','lunch','dinner','snack')),
  place_kind TEXT NOT NULL DEFAULT 'home' CHECK(place_kind IN ('home','out')),
  place_name TEXT NOT NULL DEFAULT '',
  place_lat REAL,
  place_lng REAL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','analyzing','ready','failed','confirmed')),
  error TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  totals TEXT NOT NULL DEFAULT '{}',
  claimed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS meals_day_idx ON meals(day, eaten_at);
CREATE INDEX IF NOT EXISTS meals_status_idx ON meals(status, eaten_at);

CREATE TABLE IF NOT EXISTS meal_photos (
  id TEXT PRIMARY KEY,
  meal_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  taken_at TEXT
);
CREATE INDEX IF NOT EXISTS meal_photos_meal_idx ON meal_photos(meal_id, position);

CREATE TABLE IF NOT EXISTS meal_items (
  id TEXT PRIMARY KEY,
  meal_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  name_th TEXT NOT NULL DEFAULT '',
  grams REAL NOT NULL,
  source TEXT NOT NULL DEFAULT 'estimate' CHECK(source IN ('label','official','my_food','estimate','manual')),
  confidence REAL,
  portion_note TEXT NOT NULL DEFAULT '',
  per100 TEXT NOT NULL,
  nutrients TEXT NOT NULL,
  ingredients TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS meal_items_meal_idx ON meal_items(meal_id, position);

CREATE TABLE IF NOT EXISTS meal_analyses (
  id TEXT PRIMARY KEY,
  meal_id TEXT NOT NULL,
  status TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  seconds REAL,
  error TEXT NOT NULL DEFAULT '',
  raw TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS meal_analyses_meal_idx ON meal_analyses(meal_id, created_at);

-- 日本食品標準成分表(八訂)増補2023 の100gあたり。Mac の collector/meals/import_foods.py が送る。
CREATE TABLE IF NOT EXISTS food_composition (
  food_code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kcal REAL NOT NULL DEFAULT 0,
  protein REAL NOT NULL DEFAULT 0,
  fat REAL NOT NULL DEFAULT 0,
  carbs REAL NOT NULL DEFAULT 0,
  sugar REAL NOT NULL DEFAULT 0,
  fiber REAL NOT NULL DEFAULT 0,
  salt REAL NOT NULL DEFAULT 0,
  vit_a REAL NOT NULL DEFAULT 0,
  vit_b1 REAL NOT NULL DEFAULT 0,
  vit_b2 REAL NOT NULL DEFAULT 0,
  vit_b6 REAL NOT NULL DEFAULT 0,
  vit_b12 REAL NOT NULL DEFAULT 0,
  vit_c REAL NOT NULL DEFAULT 0,
  vit_d REAL NOT NULL DEFAULT 0,
  vit_e REAL NOT NULL DEFAULT 0,
  potassium REAL NOT NULL DEFAULT 0,
  calcium REAL NOT NULL DEFAULT 0,
  magnesium REAL NOT NULL DEFAULT 0,
  iron REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'mext'
);
