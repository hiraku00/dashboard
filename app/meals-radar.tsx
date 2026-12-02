import { RADAR_AXES, energyPercent, radarAxes, radarPoint, radarPolygon, radarTargetsFrom } from "./lib/meal-radar";
import type { DailyTargets } from "./lib/meal-targets";
import { formatNutrient, type Nutrients } from "./lib/meal-nutrients";

/** 1日の栄養の五角形グラフ。外側の五角形が目安(100%)、内側の塗りが、いまの合計。
 *  色だけに頼らないよう、軸ごとの数字(実際の量と、目安に対する%)も、図の下に並べる。 */

const SIZE = 260;
const CENTER = SIZE / 2;
const RADIUS = 78;          // 100%の位置。外側(150%)の分の余白が、ラベルの置き場になる
const RINGS = [0.5, 1];

export function NutrientRadar({ totals, targets, scopeLabel = "1日" }: { totals: Nutrients; targets: DailyTargets; scopeLabel?: string }) {
  const radarTargets = radarTargetsFrom(targets);
  const axes = radarAxes(totals, radarTargets);
  const count = axes.length;
  const kcal = Math.round(totals.kcal);
  const summary = `${kcal}キロカロリー(${scopeLabel}の目安の${energyPercent(totals.kcal, radarTargets.kcal)}%)。${axes.map((axis) => `${axis.label} ${axis.percent}%`).join("、")}`;
  return (
    <div className="ml-radar">
      <div className="ml-radar-figure">
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={summary}>
          {RINGS.map((ratio) => (
            <polygon key={ratio} className={ratio === 1 ? "ml-radar-ring is-target" : "ml-radar-ring"} points={radarPolygon(Array(count).fill(ratio), RADIUS, CENTER, CENTER)} />
          ))}
          {axes.map((axis, index) => {
            const end = radarPoint(index, count, 1, RADIUS, CENTER, CENTER);
            const label = radarPoint(index, count, 1.42, RADIUS, CENTER, CENTER);
            const anchor = label.x < CENTER - 6 ? "end" : label.x > CENTER + 6 ? "start" : "middle";
            return (
              <g key={axis.key}>
                <line className="ml-radar-axis" x1={CENTER} y1={CENTER} x2={end.x} y2={end.y} />
                <text className="ml-radar-label" x={label.x} y={label.y} textAnchor={anchor} dominantBaseline="middle">{axis.label}</text>
              </g>
            );
          })}
          <polygon className="ml-radar-value" points={radarPolygon(axes.map((axis) => axis.ratio), RADIUS, CENTER, CENTER)} />
          {axes.map((axis, index) => {
            const point = radarPoint(index, count, axis.ratio, RADIUS, CENTER, CENTER);
            return <circle key={axis.key} className={axis.key === "salt" && axis.percent > 100 ? "ml-radar-dot is-over" : "ml-radar-dot"} cx={point.x} cy={point.y} r={3} />;
          })}
        </svg>
        <div className="ml-radar-energy">
          <strong>{kcal}</strong><span>kcal</span>
          <small>目安 {Math.round(radarTargets.kcal)}kcal の {energyPercent(totals.kcal, radarTargets.kcal)}%</small>
        </div>
      </div>
      <ul className="ml-radar-list" aria-label={`${scopeLabel}の目安に対する割合`}>
        {RADAR_AXES.map((axis) => {
          const row = axes.find((entry) => entry.key === axis.key)!;
          return (
            <li key={axis.key} className={axis.key === "salt" && row.percent > 100 ? "is-over" : undefined}>
              <span>{axis.label}</span>
              <strong>{formatNutrient(axis.key, totals[axis.key])}</strong>
              <small>{row.percent}%</small>
            </li>
          );
        })}
      </ul>
      <p className="ml-hint">100%は、{scopeLabel}の目安(設定した目標)。塩分は、目安を超えると赤くなります。</p>
    </div>
  );
}
