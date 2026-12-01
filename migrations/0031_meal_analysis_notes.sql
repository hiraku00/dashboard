-- 食事の解析の補足(docs/meal-analysis-prompt.md)。同じ内容が db/index.ts の ensureSchema()(schema version 30)にもある。
-- meals.analysis_notes: メモの反映・置いた前提・本人に確かめたいこと(JSON。{ memoApplied[], assumptions[], questions[] })
-- meal_items.detail: 料理ごとの根拠(JSON。{ observations, portionBasis, alternatives[], dishRef, eatenRatio, cooking, flags[] })
-- meal_analyses.prompt_version: どの版のプロンプトで解析したか
ALTER TABLE meals ADD COLUMN analysis_notes TEXT NOT NULL DEFAULT '{}';
ALTER TABLE meal_items ADD COLUMN detail TEXT NOT NULL DEFAULT '{}';
ALTER TABLE meal_analyses ADD COLUMN prompt_version TEXT NOT NULL DEFAULT '';
