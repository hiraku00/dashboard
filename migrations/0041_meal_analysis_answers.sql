-- 食事の解析の「確かめたいこと」への本人の答え(docs/meal-analysis-prompt.md)。同じ内容が db/index.ts の ensureSchema()(schema version 38)にもある。
-- meals.analysis_answers: JSON。[{ question, answer }](古い順。同じ質問は新しい答えで置き換える。最大12組)
-- メモ(note)とは別に持つ。一覧にはメモも答えも出さず、解析し直すときに解析へ渡す。
ALTER TABLE meals ADD COLUMN analysis_answers TEXT NOT NULL DEFAULT '[]';
