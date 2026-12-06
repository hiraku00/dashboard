import { PortalHeader } from "../portal-nav";
import { HEALTH_RANGES, HealthView, type HealthRange } from "../health-view";
import { shiftDay } from "@/app/lib/health-input";
import { healthModel, type HealthModel } from "@/app/lib/queries/health";
import { todoDate } from "@/app/lib/todo-date";

type Params = { range?: string | string[] };
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

// Server Component: 期間(?range=week|month|quarter、既定は1か月)の分を D1 から1回の batch で読み(app/lib/queries/health.ts)、描く。
// データは iPhone のショートカットが1日1回 POST /api/health/daily へ送る(docs/health-shortcut.md)。
export default async function HealthPage({ searchParams }: { searchParams?: Promise<Params> }) {
  const params = (await searchParams) ?? {};
  const requested = first(params.range);
  const range: HealthRange = HEALTH_RANGES.some((entry) => entry.value === requested) ? (requested as HealthRange) : "month";
  const count = HEALTH_RANGES.find((entry) => entry.value === range)!.days;
  const today = todoDate();
  const from = shiftDay(today, -(count - 1));

  let model: HealthModel | null = null;
  try {
    model = await healthModel(from, today);
  } catch {
    model = null;
  }
  return (
    <main className="portal-shell asset-workspace daily-report-workspace">
      <PortalHeader title="ヘルスケア" active="/health" />
      {model ? <HealthView model={model} range={range} /> : (
        <section className="asset-panel dr-panel"><p className="dr-empty">ヘルスケアの記録を読み込めませんでした。時間をおいて開き直してください。</p></section>
      )}
    </main>
  );
}
