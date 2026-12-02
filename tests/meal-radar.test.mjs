import { describe, expect, test } from "vitest";
import { RADAR_MAX_RATIO, energyPercent, radarAxes, radarPoint, radarPolygon } from "../app/lib/meal-radar.ts";
import { emptyNutrients } from "../app/lib/meal-nutrients.ts";

const DAILY_TARGETS = { kcal: 2200, protein: 65, fat: 61, carbs: 300, fiber: 21, salt: 7.5 };
const totals = (values) => ({ ...emptyNutrients(), ...values });

describe("the nutrient radar", () => {
  test("each axis is the share of the day's target; the targets themselves are 100%", () => {
    const axes = radarAxes(totals({ protein: DAILY_TARGETS.protein, fat: DAILY_TARGETS.fat / 2, carbs: 0, fiber: DAILY_TARGETS.fiber * 2, salt: DAILY_TARGETS.salt }), DAILY_TARGETS);
    expect(axes.map((axis) => axis.key)).toEqual(["protein", "fat", "carbs", "fiber", "salt"]);
    expect(axes.map((axis) => axis.percent)).toEqual([100, 50, 0, 200, 100]);
    expect(axes.map((axis) => axis.ratio)).toEqual([1, 0.5, 0, RADAR_MAX_RATIO, 1]);        // 図に描く割合は 150% で止める。数字は止めない
  });

  test("the first axis points straight up, and the others go clockwise", () => {
    expect(radarPoint(0, 5, 1, 100, 130, 130)).toEqual({ x: 130, y: 30 });
    const right = radarPoint(1, 5, 1, 100, 130, 130);
    expect(right.x).toBeGreaterThan(130);
    expect(right.y).toBeLessThan(130);
    expect(radarPoint(0, 5, 0, 100, 130, 130)).toEqual({ x: 130, y: 130 });                  // 0% は中心
  });

  test("a polygon is a list of points, one per axis", () => {
    expect(radarPolygon([1, 1, 1, 1, 1], 100, 130, 130).split(" ")).toHaveLength(5);
    expect(radarPolygon([1, 0, 0, 0, 0], 100, 130, 130).startsWith("130,30 ")).toBe(true);
  });

  test("a missing or negative amount is 0%, and the energy share follows the target", () => {
    expect(radarAxes(totals({ protein: -5 }), DAILY_TARGETS)[0].percent).toBe(0);
    expect(energyPercent(1100, 2200)).toBe(50);
    expect(energyPercent(1100, 0)).toBe(0);
  });
});
