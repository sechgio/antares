import { useEffect, useRef, useState } from "react";

export interface Series {
  key: string;
  label: string;
  color: string;
  total: number;
}

const shortDate = new Intl.DateTimeFormat("es", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const formatDay = (day: string) =>
  shortDate.format(dayMs(day)).replace(".", "");
export const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const step = value / 4;
  const magnitude = 10 ** Math.floor(Math.log10(step));
  const nice =
    [1, 2, 2.5, 5, 10].find((factor) => factor * magnitude >= step) ?? 10;
  return nice * magnitude * 4;
}

export function StackedChart({
  days,
  series,
  grid,
  format,
  highlight,
}: {
  days: string[];
  series: Series[];
  grid: Map<string, number[]>;
  format: (value: number) => string;
  highlight: string | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const plot = useRef<SVGGElement>(null);
  useEffect(() => {
    if (reducedMotion()) return;
    plot.current?.animate?.(
      [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }],
      {
        duration: 640,
        easing: "cubic-bezier(0.23, 1, 0.32, 1)",
      },
    );
  }, []);
  const stacks: number[][] = [];
  series.forEach((item, index) => {
    const values = grid.get(item.key) ?? [];
    stacks.push(
      days.map(
        (_, day) => (stacks[index - 1]?.[day] ?? 0) + (values[day] ?? 0),
      ),
    );
  });
  const top = niceCeil(Math.max(0, ...(stacks[stacks.length - 1] ?? [])));
  const ticks = [4, 3, 2, 1, 0].map((step) => (top * step) / 4);
  const x = (day: number) =>
    days.length > 1 ? (day / (days.length - 1)) * 100 : 50;
  const y = (value: number) => 100 - (value / top) * 100;
  const line = (values: number[]) =>
    values.map((value, day) => `${x(day)},${y(value)}`).join(" L");
  const labelEvery = Math.ceil(days.length / 6);

  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-3 text-2xs text-[var(--text-muted)] tabular-nums">
      <div className="flex h-44 flex-col justify-between text-right leading-none">
        {ticks.map((tick) => (
          <span key={tick} className="-my-1">
            {format(tick)}
          </span>
        ))}
      </div>
      <div
        className="relative h-44 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-offset-4 focus-visible:ring-offset-[var(--bg-surface)]"
        tabIndex={0}
        role="img"
        aria-label={`Uso diario del ${formatDay(days[0])} al ${formatDay(days[days.length - 1] ?? days[0])}. Usa las flechas para ver cada día.`}
        onKeyDown={(event) => {
          if (event.key === "Escape" && hover !== null) {
            event.stopPropagation();
            setHover(null);
            return;
          }
          const step =
            event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (!step) return;
          event.preventDefault();
          setHover((current) =>
            Math.min(
              days.length - 1,
              Math.max(0, (current ?? (step > 0 ? -1 : days.length)) + step),
            ),
          );
        }}
        onBlur={() => setHover(null)}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const ratio = Math.min(
            1,
            Math.max(0, (event.clientX - box.left) / box.width),
          );
          setHover(Math.round(ratio * (days.length - 1)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <svg
          className="absolute inset-0 size-full overflow-visible"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden
        >
          {ticks.map((tick) => (
            <line
              key={tick}
              x1="0"
              x2="100"
              y1={y(tick)}
              y2={y(tick)}
              stroke="var(--border-subtle)"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <g ref={plot}>
            {series.map((item, index) => {
              const upper = stacks[index];
              const lower = stacks[index - 1] ?? days.map(() => 0);
              const back = lower
                .map((value, day) => `${x(day)},${y(value)}`)
                .reverse()
                .join(" L");
              return (
                <g
                  key={item.key}
                  className="transition-opacity duration-150 ease-[var(--ease-out)]"
                  opacity={highlight && highlight !== item.key ? 0.2 : 1}
                >
                  <path
                    d={`M${line(upper)} L${back} Z`}
                    fill={item.color}
                    fillOpacity={0.28}
                  />
                  <path
                    d={`M${line(upper)}`}
                    fill="none"
                    stroke={item.color}
                    strokeWidth={1.5}
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              );
            })}
          </g>
          {hover !== null && (
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1="0"
              y2="100"
              stroke="var(--border-medium)"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
        {hover !== null &&
          series.map((item, index) =>
            grid.get(item.key)?.[hover] ? (
              <span
                key={item.key}
                aria-hidden
                className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-[var(--bg-surface)]"
                style={{
                  left: `${x(hover)}%`,
                  top: `${y(stacks[index][hover])}%`,
                  background: item.color,
                }}
              />
            ) : null,
          )}
        {hover !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 min-w-36 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-xs text-[var(--text-primary)] shadow-lg"
            style={
              x(hover) > 60
                ? { right: `${100 - x(hover)}%`, marginRight: 8 }
                : { left: `${x(hover)}%`, marginLeft: 8 }
            }
          >
            <p className="mb-1 font-medium">{formatDay(days[hover])}</p>
            {series.map((item) => {
              const value = grid.get(item.key)?.[hover] ?? 0;
              return value > 0 ? (
                <p key={item.key} className="flex items-center gap-1.5">
                  <span
                    className="size-2 rounded-[2px]"
                    style={{ background: item.color }}
                  />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  <span className="tabular-nums">{format(value)}</span>
                </p>
              ) : null;
            })}
            {!(stacks[stacks.length - 1]?.[hover] ?? 0) && (
              <p className="text-[var(--text-muted)]">Sin uso</p>
            )}
          </div>
        )}
      </div>
      <div />
      <div className="relative mt-2 h-4">
        {days.map((day, index) =>
          index % labelEvery === 0 || index === days.length - 1 ? (
            <span
              key={day}
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: `${x(index)}%` }}
              hidden={
                index !== days.length - 1 &&
                days.length - 1 - index < labelEvery / 2
              }
            >
              {formatDay(day)}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}
