-- iPhone アプリ向け(schema version 35)。同じ内容が db/index.ts の ensureSchema() にもある。
-- client_request_id: 再送で二重に記録しないためのキー。meal_food_revision: 成分表を書き換えるたびに上がる版。
ALTER TABLE meals ADD COLUMN client_request_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS meals_client_request_idx ON meals(client_request_id) WHERE client_request_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS meal_food_revision (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
