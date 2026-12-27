import { MEAL_TYPES } from "@/app/lib/meal-input";
import { historyItems } from "@/app/lib/queries/meal";
import { route } from "@/app/lib/route";
import { mealToday } from "@/app/lib/meal-time";

/** GET /api/meals/history?mealType=&q=: 過去60日に確定した品目を、名前でまとめて最大30件(回数の多い順)。履歴から記録するときの候補。
 *  mealType が空なら全部の食事、q があれば名前の部分一致。
 *  parts=1 なら、品目を食材に分けたもの(parts)も返す(マイメニューを作るとき)。 */
export const GET = route(async (request: Request) => {
  const params = new URL(request.url).searchParams;
  const mealType = params.get("mealType") ?? "";
  if (mealType && !(MEAL_TYPES as readonly string[]).includes(mealType)) return Response.json({ error: "mealTypeは breakfast・lunch・dinner・snack か空です。" }, { status: 400 });
  const term = (params.get("q") ?? "").trim().slice(0, 40);
  return Response.json({ items: await historyItems(mealToday(), mealType, term, params.get("parts") === "1") });
});
