-- 筋トレ記録(iPhone アプリ Workout Log から同期、docs/workout-log-design.md)。同じ内容が db/index.ts の ensureSchema()(schema version 40)にもある。
CREATE TABLE IF NOT EXISTS workout_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  muscle_group TEXT NOT NULL DEFAULT '',
  is_custom INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  exercise_key TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workouts (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0,
  edited_start_at TEXT,
  edited_end_at TEXT,
  start_at TEXT,
  end_at TEXT,
  training_sec INTEGER,
  exercise_count INTEGER NOT NULL DEFAULT 0,
  set_count INTEGER NOT NULL DEFAULT 0,
  rep_count INTEGER NOT NULL DEFAULT 0,
  volume_kg REAL NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL DEFAULT '',
  rev INTEGER NOT NULL DEFAULT 1,
  seq INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL DEFAULT 'app',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS workouts_day_idx ON workouts(day) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS workouts_seq_idx ON workouts(seq);
CREATE TABLE IF NOT EXISTS workout_exercises (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  template_id TEXT,
  exercise_key TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  sets TEXT NOT NULL DEFAULT '[]',
  day TEXT NOT NULL,
  set_count INTEGER NOT NULL DEFAULT 0,
  volume_kg REAL NOT NULL DEFAULT 0,
  max_weight_kg REAL NOT NULL DEFAULT 0,
  best_e1rm_epley REAL,
  best_e1rm_oconner REAL,
  best_bw_reps INTEGER
);
CREATE INDEX IF NOT EXISTS workout_exercises_workout_idx ON workout_exercises(workout_id, position);
CREATE INDEX IF NOT EXISTS workout_exercises_key_idx ON workout_exercises(exercise_key, day);
CREATE TABLE IF NOT EXISTS workout_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workout_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workout_revisions_workout_idx ON workout_revisions(workout_id, id);
CREATE TABLE IF NOT EXISTS workout_sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
