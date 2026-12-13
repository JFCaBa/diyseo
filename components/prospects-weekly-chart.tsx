import { formatDate, formatNumber } from "@/lib/i18n/translate";
import type { UiLocale } from "@/lib/i18n/locale";
import type { WeekRow } from "@/lib/prospects/report";

export type ProspectsWeeklyChartLabels = {
  ariaLabel: string;
  sent: string;
  replied: string;
  unsubscribed: string;
};

type ProspectsWeeklyChartProps = {
  weeks: WeekRow[];
  labels: ProspectsWeeklyChartLabels;
  locale: UiLocale;
};

const WIDTH = 640;
const HEIGHT = 200;
const TOP = 16;
const BOTTOM = 28;
const BAR = 14;
const GAP = 3;

export function ProspectsWeeklyChart({ weeks, labels, locale }: ProspectsWeeklyChartProps) {
  const max = Math.max(1, ...weeks.flatMap((w) => [w.sent, w.replied, w.unsubscribed]));
  const plotHeight = HEIGHT - TOP - BOTTOM;
  const slot = WIDTH / weeks.length;
  const series = [
    { key: "sent", label: labels.sent, className: "fill-sky-500", swatch: "bg-sky-500" },
    { key: "replied", label: labels.replied, className: "fill-accent", swatch: "bg-accent" },
    { key: "unsubscribed", label: labels.unsubscribed, className: "fill-amber-500", swatch: "bg-amber-500" }
  ] as const;
  const groupWidth = BAR * 3 + GAP * 2;

  return (
    <div>
      <svg role="img" aria-label={labels.ariaLabel} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="h-auto w-full">
        <line x1={0} x2={WIDTH} y1={HEIGHT - BOTTOM} y2={HEIGHT - BOTTOM} className="stroke-slate-200" />
        {weeks.map((week, weekIndex) => {
          const x0 = weekIndex * slot + (slot - groupWidth) / 2;
          return (
            <g key={week.weekStart.toISOString()}>
              {series.map((s, i) => {
                const value = week[s.key];
                const h = (value / max) * plotHeight;
                const x = x0 + i * (BAR + GAP);
                return (
                  <g key={s.key}>
                    <rect x={x} y={HEIGHT - BOTTOM - h} width={BAR} height={h} rx={2} className={s.className} />
                    {value > 0 ? (
                      <text
                        x={x + BAR / 2}
                        y={HEIGHT - BOTTOM - h - 4}
                        textAnchor="middle"
                        className="fill-slate-600 text-[10px]"
                      >
                        {formatNumber(value, locale)}
                      </text>
                    ) : null}
                  </g>
                );
              })}
              <text x={weekIndex * slot + slot / 2} y={HEIGHT - 8} textAnchor="middle" className="fill-slate-500 text-[11px]">
                {formatDate(week.weekStart, locale, { day: "numeric", month: "short" })}
              </text>
            </g>
          );
        })}
      </svg>
      <ul className="mt-3 flex flex-wrap gap-4 text-xs text-slate-600">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-sm ${s.swatch}`} />
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
