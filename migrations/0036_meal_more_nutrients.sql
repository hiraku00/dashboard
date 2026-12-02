-- 栄養素を4つ足す(リン・亜鉛・葉酸・コレステロール。日本食品標準成分表の本表にある列)。同じ内容が db/index.ts(schema version 34)にもある。
-- 成分表の取り込みをやり直すまで、既存の食品はすべて 0。記録済みの品目の per100 には無いキーなので、画面は「不明」として扱う。
ALTER TABLE food_composition ADD COLUMN phosphorus REAL NOT NULL DEFAULT 0;
ALTER TABLE food_composition ADD COLUMN zinc REAL NOT NULL DEFAULT 0;
ALTER TABLE food_composition ADD COLUMN folate REAL NOT NULL DEFAULT 0;
ALTER TABLE food_composition ADD COLUMN cholesterol REAL NOT NULL DEFAULT 0;
