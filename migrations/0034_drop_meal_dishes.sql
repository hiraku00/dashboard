-- 料理(my_dishes。0033で作った)は使わないことにしたので、テーブルを消す。マイメニューは、食材と量を並べた平らなセットだけにする。
-- 同じ内容が db/index.ts の ensureSchema()(schema version 33)にもある。
DROP TABLE IF EXISTS my_dishes;
