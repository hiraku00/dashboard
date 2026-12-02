-- 食事の1日の目安(目標)。同じ内容が db/index.ts の ensureSchema()(schema version 34)にもある。docs/meal-next-design.md §3。
-- effective_from: この日から効く(YYYY-MM-DD、Asia/Bangkok)。同じ日に何度直しても1行。過去の日は、その日に効いていた目標で見る。
-- profile: {sex, birthYear, heightCm, weightKg, activity, kcalAdjust}。pfc: {p, f, c}(%)。overrides: 手で直した栄養素だけ {fiber: 25, ...}。
-- 栄養素ごとの目安は保存せず、これらから毎回計算する(app/lib/meal-targets.ts)。
CREATE TABLE IF NOT EXISTS meal_targets (
  id TEXT PRIMARY KEY,
  effective_from TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('calc','manual')),
  profile TEXT NOT NULL DEFAULT '{}',
  kcal REAL NOT NULL,
  pfc TEXT NOT NULL,
  overrides TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS meal_targets_from_idx ON meal_targets(effective_from);
