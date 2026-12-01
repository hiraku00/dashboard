-- 料理(作り方の違いをまとめたもの。例「鶏むねの調理」= 塩+料理酒 / 塩麹のみ)。マイメニューの部品として参照できる。docs/meal-my-menu.md。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 32)にもある。
-- my_dishes.variants: 作り方の並び(JSON。[{ id, name, items: [{ foodCode, label, grams }] }])。栄養は記録のたびに成分表の値から計算する。
-- my_menus.items は、食材 { foodCode, label, grams } のほかに、料理の参照 { kind: "dish", dishId, variantId }(既定の作り方)も入る。
CREATE TABLE IF NOT EXISTS my_dishes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  variants TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
