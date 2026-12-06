import { describe, expect, test } from "vitest";
import { bangkokDay, canonicalWorkout, contentHash, estimateOneRM, exerciseKey, exerciseStats, workoutStats } from "../app/lib/workout-stats.ts";
import { parseSyncRequest, readWorkout } from "../app/lib/workout-input.ts";

const set = (id, weightKg, reps, done = true, completedAt = null, extra = {}) => ({ id, order: 0, weightKg, bodyweight: false, reps, done, completedAt, comment: "", ...extra });
const workout = (exercises, extra = {}) => ({ id: "w1w1w1w1", day: "2026-12-05", name: "", notes: "", isActive: false, editedStartAt: null, editedEndAt: null, exercises, ...extra });
const exercise = (id, sets) => ({ id, order: 0, templateId: "t1t1t1t1", notes: "", sets });

describe("the same definitions as the app", () => {
  test("estimated 1RM: Epley and O'Conner, zero when weight or reps is not positive", () => {
    expect(estimateOneRM(60, 10, "epley")).toBeCloseTo(80);
    expect(estimateOneRM(60, 10, "oConner")).toBeCloseTo(75);
    expect(estimateOneRM(0, 10, "epley")).toBe(0);
    expect(estimateOneRM(60, 0, "epley")).toBe(0);
  });

  test("an exercise counts only finished sets; bodyweight adds no volume and has its own best reps", () => {
    const stats = exerciseStats([set("a", 40, 10), set("b", 45, 8), set("c", 100, 5, false), { ...set("d", null, 8), bodyweight: true }]);
    expect(stats.setCount).toBe(3);
    expect(stats.volumeKg).toBe(40 * 10 + 45 * 8);
    expect(stats.maxWeightKg).toBe(45);
    expect(stats.bestEpley).toBeCloseTo(Math.max(40 * (1 + 10 / 30), 45 * (1 + 8 / 30)));
    expect(stats.bestBwReps).toBe(8);
  });

  test("a workout counts exercises that have a finished set", () => {
    const stats = workoutStats(workout([exercise("e1", [set("a", 40, 10)]), exercise("e2", [set("b", 40, 10, false)])]));
    expect(stats).toMatchObject({ exerciseCount: 1, setCount: 1, repCount: 10, volumeKg: 400 });
  });
});

describe("start and end time", () => {
  test("the Bangkok day of a UTC time", () => {
    expect(bangkokDay("2026-12-05T17:00:00Z")).toBe("2026-12-06");
    expect(bangkokDay("2026-12-05T16:59:00Z")).toBe("2026-12-05");
    expect(bangkokDay("nope")).toBe(null);
  });

  test("the first and last finished set of the day; sets finished on another day are ignored", () => {
    const stats = workoutStats(workout([exercise("e1", [
      set("a", 40, 10, true, "2026-12-05T11:00:00Z"),
      set("b", 40, 10, true, "2026-12-05T12:10:00Z"),
      set("c", 40, 10, true, "2026-12-07T02:00:00Z"),
    ])]));
    expect(stats.startAt).toBe("2026-12-05T11:00:00.000Z");
    expect(stats.endAt).toBe("2026-12-05T12:10:00.000Z");
    expect(stats.trainingSec).toBe(70 * 60);
  });

  test("a hand-edited time wins, and an end before the start gives no duration", () => {
    const edited = workoutStats(workout([exercise("e1", [set("a", 40, 10, true, "2026-12-05T11:00:00Z")])], { editedEndAt: "2026-12-05T10:00:00.000Z" }));
    expect(edited.startAt).toBe("2026-12-05T11:00:00.000Z");
    expect(edited.endAt).toBe("2026-12-05T10:00:00.000Z");
    expect(edited.trainingSec).toBe(null);
  });
});

describe("keys and hashes", () => {
  test("a built-in exercise is the same by name; a custom one only by id", () => {
    expect(exerciseKey({ id: "x", name: "ベンチ", isCustom: false })).toBe("name:ベンチ");
    expect(exerciseKey({ id: "x", name: "ベンチ", isCustom: true })).toBe("id:x");
  });

  test("the hash ignores the order the sets arrive in", async () => {
    const a = workout([exercise("e1", [{ ...set("a", 40, 10), order: 0 }, { ...set("b", 45, 8), order: 1 }])]);
    const b = workout([exercise("e1", [{ ...set("b", 45, 8), order: 1 }, { ...set("a", 40, 10), order: 0 }])]);
    expect(canonicalWorkout(a)).toBe(canonicalWorkout(b));
    expect(await contentHash(a)).toBe(await contentHash(b));
    expect(await contentHash(a)).not.toBe(await contentHash(workout([exercise("e1", [set("a", 41, 10)])])));
  });
});

describe("input", () => {
  const body = (extra = {}) => ({ id: "ABCDEF12-0000-0000-0000-000000000001", day: "2026-12-05", name: "", notes: "", isActive: false, exercises: [{ id: "E1E1E1E1", order: 0, templateId: "T1T1T1T1", notes: "", sets: [{ id: "S1S1S1S1", order: 0, weightKg: 40, bodyweight: false, reps: 10, done: true, completedAt: "2026-12-05T11:00:00+00:00", comment: "" }] }], ...extra });

  test("ids are lower-cased and times become UTC ISO", () => {
    const read = readWorkout(body());
    expect(read.ok).toBe(true);
    expect(read.value.id).toBe("abcdef12-0000-0000-0000-000000000001");
    expect(read.value.exercises[0].templateId).toBe("t1t1t1t1");
    expect(read.value.exercises[0].sets[0].completedAt).toBe("2026-12-05T11:00:00.000Z");
  });

  test("a bodyweight set has no weight, and an unfinished set keeps no completion time", () => {
    const read = readWorkout(body({ exercises: [{ id: "e1e1e1e1", templateId: null, sets: [{ id: "s1s1s1s1", weightKg: 99, bodyweight: true, reps: 5, done: false, completedAt: "2026-12-05T11:00:00Z" }] }] }));
    expect(read.value.exercises[0].sets[0]).toMatchObject({ weightKg: null, bodyweight: true, completedAt: null });
  });

  test("bad values are refused", () => {
    expect(readWorkout(body({ day: "2026-13-40" })).ok).toBe(false);
    expect(readWorkout(body({ name: "x".repeat(501) })).ok).toBe(false);
    expect(readWorkout(body({ exercises: [{ id: "e1e1e1e1", sets: [{ id: "s1s1s1s1", weightKg: 1000, reps: 1 }] }] })).ok).toBe(false);
    expect(readWorkout(body({ exercises: [{ id: "e1e1e1e1", sets: [{ id: "s1s1s1s1", weightKg: 10, reps: 1.5 }] }] })).ok).toBe(false);
    expect(readWorkout(body({ exercises: [{ id: "e1e1e1e1", sets: [] }, { id: "e1e1e1e1", sets: [] }] })).ok).toBe(false);
  });

  test("a sync of more than 20 workouts is refused with 413", () => {
    const upserts = Array.from({ length: 21 }, () => ({ baseRev: 0, workout: body() }));
    expect(parseSyncRequest({ cursor: 0, upserts })).toMatchObject({ ok: false, status: 413 });
    expect(parseSyncRequest({ cursor: 0, upserts: upserts.slice(0, 2) }).ok).toBe(true);
    expect(parseSyncRequest({ cursor: -1 }).ok).toBe(false);
  });
});
