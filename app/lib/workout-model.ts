/** 筋トレ記録(docs/workout-log-design.md)の型。iPhone アプリ Workout Log(~/Practice/gym-app)との契約の正本。
 *  変えたらアプリの DTO も同じ日に直す。D1 も cloudflare:workers も使わない(テストと画面から読める)。 */

export type WorkoutSetDto = {
  id: string;
  order: number;
  /** kg。自重のセットは null(アプリの -1 はここへ持ち込まない) */
  weightKg: number | null;
  bodyweight: boolean;
  reps: number;
  done: boolean;
  /** 完了にした時刻(UTC の ISO)。後から Web で完了にした分は null */
  completedAt: string | null;
  comment: string;
};

export type WorkoutExerciseDto = {
  id: string;
  order: number;
  templateId: string | null;
  notes: string;
  sets: WorkoutSetDto[];
};

export type WorkoutDto = {
  id: string;
  /** Asia/Bangkok の日付 YYYY-MM-DD */
  day: string;
  name: string;
  notes: string;
  isActive: boolean;
  editedStartAt: string | null;
  editedEndAt: string | null;
  exercises: WorkoutExerciseDto[];
};

export type WorkoutTemplateDto = {
  id: string;
  name: string;
  category: string;
  muscleGroup: string;
  isCustom: boolean;
  isArchived: boolean;
};

export type WorkoutAppInfo = { version: string; weightUnit: "kg" | "lbs"; oneRMFormula: "epley" | "oConner" };

export type SyncUpsert = { baseRev: number; workout: WorkoutDto };
export type SyncDelete = { id: string; baseRev: number };

export type SyncRequest = {
  cursor: number;
  app: WorkoutAppInfo | null;
  templates: WorkoutTemplateDto[];
  upserts: SyncUpsert[];
  deletes: SyncDelete[];
};

export type ServerWorkout = { id: string; rev: number; workout: WorkoutDto };

export type SyncResponse = {
  accepted: { id: string; rev: number }[];
  conflicts: { id: string; rev: number; workout: WorkoutDto | null; deleted: boolean }[];
  changes: ServerWorkout[];
  deleted: { id: string; rev: number }[];
  cursor: number;
  /** true なら、受け取りきれていない変更がある(もう一度送る) */
  more: boolean;
};

export const MAX_SYNC_UPSERTS = 20;
export const MAX_SYNC_DELETES = 100;
export const MAX_EXERCISES = 30;
export const MAX_SETS = 50;
export const MAX_TEXT = 500;
export const CATEGORY_ORDER = ["胸", "背中", "脚", "肩", "腕", "体幹"];
