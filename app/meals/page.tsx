import { PortalHeader } from "../portal-nav";
import { MealsApp } from "../meals-app";
import { isMealDay } from "@/app/lib/meal-input";
import { mealsModel } from "@/app/lib/queries/meal";
import { mealToday } from "@/app/lib/meal-time";
import type { MealsModel } from "@/app/lib/meal-model";

type Params = { date?: string | string[]; tab?: string | string[] };
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

// Server Component: その日の食事と、確認が要る食事を D1 から読み(app/lib/queries/meal.ts)、クライアントへ渡す。
// 開いたときは、記録タブ・今日。日を替えるのはリンク(?date=)で、サーバーが読み直す。
export default async function MealsPage({ searchParams }: { searchParams?: Promise<Params> }) {
  const params = (await searchParams) ?? {};
  const today = mealToday();
  const requested = first(params.date);
  const day = isMealDay(requested) ? requested : today;
  const requestedTab = first(params.tab);
  const tab = requestedTab === "day" || requestedTab === "menu" || requestedTab === "stats" ? requestedTab : "log";

  let model: MealsModel | null = null;
  try {
    model = await mealsModel(day, today);
  } catch {
    model = null;
  }

  if (!model) {
    return (
      <main className="portal-shell asset-workspace daily-report-workspace">
        <PortalHeader title="食事" active="/meals" />
        <section className="asset-panel dr-panel"><p className="dr-empty">食事の記録を読み込めませんでした。時間をおいて開き直してください。</p></section>
      </main>
    );
  }
  // 日が変わるたびに状態(開いているタブ以外)を作り直す
  return <MealsApp key={model.day} model={model} initialTab={tab} />;
}
