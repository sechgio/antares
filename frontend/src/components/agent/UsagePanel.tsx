import { useEffect, useId, useRef, useState } from "react";
import { Check, Download, X } from "lucide-react";
import {
  agentApi,
  type AgentDailyUsage,
  type AgentProfile,
} from "../../api/agentApi";
import { arrayBufferToBase64 } from "../../utils/bytesToBase64";
import { downloadBase64Blob } from "../../utils/pdfAssets";
import Button from "../ui/Button";
import { DialogSurface } from "../ui/Dialog";
import { formatCost } from "./ContextUsage";
import {
  dayMs,
  formatDay,
  reducedMotion,
  StackedChart,
  type Series,
} from "./UsageChart";

type Mode = "origin" | "bot";
type Metric = "cost" | "tokens";

const DAYS = 30;
const MAX_SERIES = 7;
const OTHER = "__other";
const PALETTE = [
  "#1d7bf2",
  "#10b39b",
  "#f26b1d",
  "#f5a524",
  "#e5484d",
  "#e93d82",
  "#8e4ec6",
];
const OTHER_COLOR = "#9a9ca3";
const integer = new Intl.NumberFormat("es-PE");
const compact = new Intl.NumberFormat("es-PE", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const percent = new Intl.NumberFormat("es-PE", {
  style: "percent",
  maximumFractionDigits: 1,
});
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function dayRange(rows: AgentDailyUsage[]): string[] {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const known = rows.map((row) => dayMs(row.day));
  const end = Math.max(today, ...known);
  const start = Math.min(end - (DAYS - 1) * 86_400_000, ...known);
  const days: string[] = [];
  for (let ms = start; ms <= end; ms += 86_400_000) days.push(isoDay(ms));
  return days;
}

function exportCsv(rows: AgentDailyUsage[]) {
  const csv = [
    "dia,bot_id,rutina_id,tokens,costo_usd,tokens_sin_tarifa",
    ...rows.map((row) =>
      [
        row.day,
        row.profile_id,
        row.routine_id,
        row.tokens,
        row.cost_usd?.toFixed(9) ?? "",
        row.unpriced_tokens,
      ]
        .map((value) => `"${String(value).replaceAll('"', '""')}"`)
        .join(","),
    ),
  ].join("\r\n");
  const bytes = new TextEncoder().encode(csv);
  downloadBase64Blob(
    arrayBufferToBase64(bytes.buffer),
    "uso-bots.csv",
    "text/csv;charset=utf-8",
  );
}

function Pills<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: [T, string][];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-8 shrink-0 items-center gap-0.5 rounded-full bg-[var(--bg-input)] p-[3px]"
    >
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          onClick={() => onChange(option)}
          className={`h-full whitespace-nowrap rounded-full px-3 text-xs font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
            option === value
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm ring-1 ring-[var(--border-subtle)]"
              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export default function UsagePanel({
  profiles,
  onClose,
  onConfigure,
}: {
  profiles: AgentProfile[];
  onClose: () => void;
  onConfigure: (profile: AgentProfile) => void;
}) {
  const titleId = useId();
  const [result, setResult] = useState<
    { rows: AgentDailyUsage[] } | { error: true } | null
  >(null);
  const [mode, setMode] = useState<Mode>("origin");
  const [metric, setMetric] = useState<Metric | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [peek, setPeek] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  useEffect(() => {
    if (!downloaded) return;
    const timer = window.setTimeout(() => setDownloaded(false), 1600);
    return () => window.clearTimeout(timer);
  }, [downloaded]);
  useEffect(() => {
    let active = true;
    void agentApi.agentUsageList().then(
      (usage) => active && setResult(usage),
      () => active && setResult({ error: true }),
    );
    return () => {
      active = false;
    };
  }, []);

  const allRows = result && "rows" in result ? result.rows : [];
  const activeMetric: Metric =
    metric ??
    (allRows.some((row) => (row.cost_usd ?? 0) > 0) ? "cost" : "tokens");
  const body = useRef<HTMLDivElement>(null);
  const lastView = useRef<{ view: string; data: string } | null>(null);
  const view = `${mode}|${activeMetric}`;
  const data = `${view}|${focus}`;
  useEffect(() => {
    const root = body.current;
    const last = lastView.current;
    lastView.current = root ? { view, data } : null;
    if (!root || !last || last.data === data) return;
    const reduce = reducedMotion();
    const targets = root.querySelectorAll<HTMLElement>(
      last.view === view ? '[data-swap="data"]' : "[data-swap]",
    );
    for (const target of targets) {
      target.animate?.(
        reduce
          ? [{ opacity: 0.4 }, { opacity: 1 }]
          : [
              { opacity: 0.4, filter: "blur(2px)" },
              { opacity: 1, filter: "blur(0)" },
            ],
        { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      );
    }
  }, [view, data]);
  const format =
    activeMetric === "cost"
      ? formatCost
      : (value: number) => compact.format(value);
  const valueOf = (row: AgentDailyUsage) =>
    activeMetric === "cost" ? (row.cost_usd ?? 0) : row.tokens;
  const profileNames = new Map(
    profiles.map((profile) => [profile.id, profile.name]),
  );
  const rawKey = (row: AgentDailyUsage) =>
    mode === "origin"
      ? row.routine_id
        ? "routine"
        : "manual"
      : row.profile_id;
  const rawLabel = (key: string) =>
    mode === "origin"
      ? key === "routine"
        ? "Rutinas"
        : "Tú"
      : key
        ? (profileNames.get(key) ?? "Bot eliminado")
        : "Antares";

  const totals = new Map<string, number>();
  for (const row of allRows)
    totals.set(rawKey(row), (totals.get(rawKey(row)) ?? 0) + valueOf(row));
  const ranked = [...totals].sort((a, b) => b[1] - a[1]);
  const visibleKeys = new Set(
    ranked
      .slice(0, ranked.length > MAX_SERIES + 1 ? MAX_SERIES : undefined)
      .map(([key]) => key),
  );
  const keyOf = (row: AgentDailyUsage) =>
    visibleKeys.has(rawKey(row)) ? rawKey(row) : OTHER;
  const series: Series[] = ranked
    .filter(([key]) => visibleKeys.has(key))
    .map(([key, total], index) => ({
      key,
      label: rawLabel(key),
      color: PALETTE[index % PALETTE.length],
      total,
    }));
  const otherTotal = ranked
    .filter(([key]) => !visibleKeys.has(key))
    .reduce((sum, [, total]) => sum + total, 0);
  if (ranked.length > visibleKeys.size)
    series.push({
      key: OTHER,
      label: "Otros",
      color: OTHER_COLOR,
      total: otherTotal,
    });

  const rows = focus ? allRows.filter((row) => keyOf(row) === focus) : allRows;
  const shown = focus ? series.filter((item) => item.key === focus) : series;
  const grandTotal = series.reduce((sum, item) => sum + item.total, 0);
  const total = shown.reduce((sum, item) => sum + item.total, 0);
  const tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  const cost = rows.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0);
  const unpriced = rows.reduce((sum, row) => sum + row.unpriced_tokens, 0);
  const days = dayRange(allRows);
  const dayIndex = new Map(days.map((day, index) => [day, index]));
  const grid = new Map<string, number[]>(
    series.map((item) => [item.key, days.map(() => 0)]),
  );
  for (const row of allRows) {
    const values = grid.get(keyOf(row));
    const index = dayIndex.get(row.day);
    if (values && index !== undefined) values[index] += valueOf(row);
  }
  const highlight = peek ?? focus;
  const focusedProfile =
    mode === "bot" && focus
      ? profiles.find((profile) => profile.id === focus)
      : undefined;
  const error = result && "error" in result;

  const secondary = [
    activeMetric === "cost"
      ? `${integer.format(tokens)} tokens`
      : tokens === unpriced
        ? "Sin tarifa"
        : formatCost(cost),
    unpriced > 0 && activeMetric === "cost"
      ? `${integer.format(unpriced)} sin tarifa`
      : null,
    `${formatDay(days[0])} – ${formatDay(days[days.length - 1] ?? days[0])}`,
  ].filter(Boolean);

  return (
    <DialogSurface
      portal
      onClose={onClose}
      labelledBy={titleId}
      className="flex max-h-[90vh] max-w-2xl flex-col gap-3 p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2
          id={titleId}
          className="text-sm font-medium text-[var(--text-secondary)]"
        >
          Uso y costo
        </h2>
        <div className="flex items-center gap-1">
          <Button
            size="none"
            variant="ghost"
            className="size-8"
            aria-label={downloaded ? "CSV descargado" : "Descargar CSV"}
            title="Descargar CSV"
            disabled={!rows.length}
            onClick={() => {
              exportCsv(rows);
              setDownloaded(true);
            }}
          >
            <span className="grid [&>*]:col-start-1 [&>*]:row-start-1 [&>*]:transition-[opacity,transform,filter] [&>*]:duration-200 [&>*]:ease-[var(--ease-out)]">
              <Download
                size={15}
                className={downloaded ? "scale-75 opacity-0 blur-[2px]" : ""}
              />
              <Check
                size={15}
                className={
                  downloaded
                    ? "text-[var(--accent-green)]"
                    : "scale-75 opacity-0 blur-[2px]"
                }
              />
            </span>
          </Button>
          <Button
            size="none"
            variant="ghost"
            className="size-8"
            aria-label="Cerrar uso y costo"
            onClick={onClose}
          >
            <X size={16} />
          </Button>
        </div>
      </div>

      <section className="custom-scrollbar flex min-h-[24rem] flex-col overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        {allRows.length ? (
          <div ref={body} className="flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0" data-swap="data">
                <p className="text-[1.75rem] font-semibold leading-tight tabular-nums tracking-tight">
                  {activeMetric === "cost"
                    ? formatCost(total)
                    : `${integer.format(total)} tokens`}
                </p>
                <p className="mt-1 text-sm text-[var(--text-secondary)] tabular-nums">
                  {focus && (
                    <span className="text-[var(--text-primary)]">
                      {shown[0]?.label} ·{" "}
                    </span>
                  )}
                  {secondary.join(" · ")}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Pills<Metric>
                  label="Medida"
                  value={activeMetric}
                  onChange={setMetric}
                  options={[
                    ["cost", "USD"],
                    ["tokens", "Tokens"],
                  ]}
                />
                <Pills<Mode>
                  label="Agrupar uso"
                  value={mode}
                  onChange={(next) => {
                    setMode(next);
                    setFocus(null);
                  }}
                  options={[
                    ["origin", "Por origen"],
                    ["bot", "Por Bot"],
                  ]}
                />
              </div>
            </div>

            <div
              className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-[var(--bg-input)]"
              aria-hidden
              data-swap="view"
            >
              {grandTotal > 0 &&
                series.map((item) => (
                  <span
                    key={item.key}
                    className="h-full rounded-full transition-opacity duration-150 ease-[var(--ease-out)]"
                    style={{
                      flexGrow: item.total,
                      flexBasis: 0,
                      minWidth: item.total > 0 ? 4 : 0,
                      background: item.color,
                      opacity: highlight && highlight !== item.key ? 0.25 : 1,
                    }}
                  />
                ))}
            </div>

            <ul
              className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4"
              data-swap="view"
              onPointerLeave={() => setPeek(null)}
            >
              {series.map((item) => (
                <li key={item.key} className="min-w-0">
                  <button
                    type="button"
                    aria-pressed={focus === item.key}
                    onClick={() =>
                      setFocus(focus === item.key ? null : item.key)
                    }
                    onPointerEnter={(event) =>
                      event.pointerType === "mouse" && setPeek(item.key)
                    }
                    className={`w-full rounded-md text-left transition-[opacity,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.98] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] ${
                      focus && focus !== item.key
                        ? "opacity-40 hover:opacity-70"
                        : ""
                    }`}
                  >
                    <span className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
                      <span
                        className="size-2.5 shrink-0 rounded-[3px]"
                        style={{ background: item.color }}
                      />
                      <span className="truncate" title={item.label}>
                        {item.label}
                      </span>
                    </span>
                    <span className="mt-0.5 block pl-[18px] text-sm font-semibold tabular-nums">
                      {format(item.total)}
                      <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                        {percent.format(
                          grandTotal ? item.total / grandTotal : 0,
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <div data-swap="data">
              <StackedChart
                days={days}
                series={shown}
                grid={grid}
                format={format}
                highlight={focus ? null : peek}
              />
            </div>

            {focusedProfile && (
              <Button
                className="agent-trace-in self-start"
                variant="secondary"
                size="sm"
                onClick={() => onConfigure(focusedProfile)}
              >
                Configurar presupuesto
              </Button>
            )}
          </div>
        ) : (
          <p
            className="m-auto py-8 text-center text-base text-[var(--text-secondary)]"
            role={error ? "alert" : "status"}
          >
            {error
              ? "No se pudo cargar el uso."
              : !result
                ? "Cargando uso…"
                : "Aún no hay uso registrado."}
          </p>
        )}
      </section>
    </DialogSurface>
  );
}
