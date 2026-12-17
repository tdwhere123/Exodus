import { AuthDiagnosticsReadScope } from "@exodus/contracts/access";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { T, useGT, useLocale, Var } from "gt-react";
import { useId, useState } from "react";

import { useEnvironmentScope } from "~/environments/access";
import {
  HOST_RESOURCE_HISTORY_INPUT,
  historyInput,
  seriesFromHistory,
  type HostRssHistory,
} from "~/environments/hostResourceHistory";
import { serverEnvironment } from "~/environments/server";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import { Button } from "~/ui/primitives/button";
import { CaretDown } from "~/ui/icons";
import {
  buildHostTrend,
  hostTrendFormat,
  TREND_HEIGHT,
  TREND_WIDTH,
  type HistoryMetric,
  type TrendMetric,
} from "./hostTrendModel";

import "./host-monitoring-trend.css";

const METRICS = ["memory", "cpu", "gpu"] as const;

function TrendFigure({
  metric,
  history,
  cpu,
  backedByTracked,
}: {
  readonly metric: HistoryMetric;
  readonly history: HostRssHistory;
  readonly cpu: readonly (number | null)[];
  readonly backedByTracked: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const id = useId();
  const trend = buildHostTrend(history, cpu, metric);
  const [cursor, inspect] = useState<number | null>(null);
  if (!trend.last || trend.peak === null) {
    return (
      <p role="status">
        <T>No samples for this metric in the retained window.</T>
      </p>
    );
  }
  const { format, unit } = hostTrendFormat(metric, trend.peak, locale);
  const clock = new Intl.DateTimeFormat(locale, {
    timeStyle: "short",
    hourCycle: "h23",
  });
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const newestPeriod = `${time.format(trend.last.startMs)}–${time.format(trend.last.endMs)}`;
  const samples = trend.segments.flat();
  const bucketCount = Math.ceil(history.windowMs / history.bucketMs);
  const timeAt =
    cursor === null
      ? trend.last.centerMs
      : Math.min(trend.endMs - 1, trend.startMs + (cursor + 0.5) * history.bucketMs);
  const point = samples.find((p) => timeAt >= p.startMs && timeAt < p.endMs);
  const reading = point ? format(point.value) : gt("No sample");
  const period = point
    ? `${time.format(point.startMs)}–${time.format(point.endMs)}`
    : time.format(timeAt);
  const metricLabel = metric === "cpu" ? gt("Average process CPU") : gt("Process RSS peak");
  const latestIso = new Date(trend.last.endMs).toISOString();
  return (
    <figure data-slot="host-trend-figure">
      <div data-slot="host-trend-reading-row">
        <figcaption>
          <span>{metricLabel}</span>
          <div>
            <strong data-slot="host-trend-reading">{reading}</strong>
            {point && <span>{unit}</span>}
          </div>
        </figcaption>
        {cursor !== null ? (
          <span data-slot="host-trend-last">{period}</span>
        ) : (
          <time data-slot="host-trend-last" dateTime={latestIso}>
            <T>
              Through <Var>{clock.format(trend.last.endMs)}</Var>
            </T>
          </time>
        )}
      </div>
      <div data-slot="host-trend-inspector">
        <svg
          data-slot="host-trend-plot"
          viewBox={`0 0 ${TREND_WIDTH} ${TREND_HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={
            metric === "cpu"
              ? gt("Retained process CPU trend")
              : gt("Retained process memory trend")
          }
        >
          <defs>
            <linearGradient id={`${id}-wash`} x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity=".20" />
              <stop offset="100%" stopColor="currentColor" stopOpacity=".02" />
            </linearGradient>
            <pattern
              id={`${id}-gap`}
              width="10"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(36)"
            >
              <path d="M0 0V6" vectorEffect="non-scaling-stroke" data-slot="host-trend-hatch" />
            </pattern>
          </defs>
          <path
            d={`M0 ${trend.y(0)}H${TREND_WIDTH}`}
            vectorEffect="non-scaling-stroke"
            data-slot="host-trend-baseline"
          />
          {trend.gaps.map(({ startMs, endMs }) => (
            <rect
              key={startMs}
              data-host-trend-gap=""
              x={trend.x(startMs)}
              y="0"
              width={trend.x(endMs) - trend.x(startMs)}
              height={TREND_HEIGHT}
              fill={`url(#${id}-gap)`}
            />
          ))}
          {trend.segments.map((segment) => {
            const first = segment[0]!;
            const last = segment.at(-1)!;
            const line = segment
              .map(
                ({ centerMs, value }, i) =>
                  `${i === 0 ? "M" : "L"}${trend.x(centerMs)},${trend.y(value)}`,
              )
              .join(" ");
            return segment.length === 1 ? (
              <circle
                key={first.startMs}
                data-host-trend-point=""
                cx={trend.x(first.centerMs)}
                cy={trend.y(first.value)}
                r="2"
                vectorEffect="non-scaling-stroke"
              />
            ) : (
              <g key={first.startMs} data-host-trend-segment="">
                <path
                  d={`${line} L${trend.x(last.centerMs)},${trend.y(0)} H${trend.x(first.centerMs)} Z`}
                  fill={`url(#${id}-wash)`}
                />
                <path d={line} data-slot="host-trend-line" vectorEffect="non-scaling-stroke" />
              </g>
            );
          })}
          {cursor !== null && (
            <line
              x1={trend.x(point?.centerMs ?? timeAt)}
              x2={trend.x(point?.centerMs ?? timeAt)}
              y1="0"
              y2={TREND_HEIGHT}
              stroke="currentColor"
              opacity=".55"
              strokeDasharray="3 3"
            />
          )}
          {point && (
            <circle
              cx={trend.x(point.centerMs)}
              cy={trend.y(point.value)}
              r="3"
              fill="currentColor"
              stroke="var(--ex-surface)"
            />
          )}
        </svg>
        <input
          type="range"
          aria-label={metricLabel}
          aria-valuetext={`${period} · ${reading} ${point ? unit : ""}`}
          min={0}
          max={bucketCount - 1}
          step={1}
          value={cursor ?? Math.floor((trend.last.centerMs - trend.startMs) / history.bucketMs)}
          onChange={(e) => inspect(e.currentTarget.valueAsNumber)}
          onPointerMove={(e) => {
            const bounds = e.currentTarget.getBoundingClientRect();
            inspect(
              Math.min(
                bucketCount - 1,
                Math.max(0, Math.floor(((e.clientX - bounds.left) / bounds.width) * bucketCount)),
              ),
            );
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === "mouse") inspect(null);
          }}
          onBlur={() => inspect(null)}
        />
      </div>
      <div data-slot="host-trend-axis" aria-hidden="true">
        <time>{clock.format(trend.startMs)}</time>
        <time>{clock.format(trend.endMs)}</time>
      </div>
      <details data-slot="host-trend-details">
        <summary>
          <span>
            {backedByTracked ? (
              <T>Tracked Exodus processes · not host-wide</T>
            ) : (
              <T>Backend processes · not host-wide</T>
            )}
          </span>
          <span data-slot="host-trend-legend">
            {trend.gaps.length ? (
              <span data-slot="host-trend-gap-key">
                <i aria-hidden="true" />
                <T>No sample</T>
              </span>
            ) : null}
            <span data-slot="host-trend-detail-label">
              <T>Details</T>
              <CaretDown size={12} aria-hidden="true" />
            </span>
          </span>
        </summary>
        <dl>
          <div>
            <dt>
              <T>Latest sampled bucket</T>
            </dt>
            <dd>
              <time dateTime={latestIso}>{newestPeriod}</time>
            </dd>
          </div>
          <div>
            <dt>
              <T>Window peak</T>
            </dt>
            <dd>
              {format(trend.peak)} {unit}
            </dd>
          </div>
        </dl>
      </details>
    </figure>
  );
}

function GpuSnapshot({ host }: { readonly host: HostResourcesSnapshot | null }) {
  const locale = useLocale();
  const bytes = host?.gpuAvailableBytes;
  const measured =
    host !== null &&
    host.gpuProvenance === "nvidia_smi" &&
    host.freshness.status !== "unknown" &&
    bytes !== undefined &&
    bytes !== null;
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" });
  return (
    <div data-slot="host-trend-gpu">
      <strong>
        <T>GPU history is not available</T>
      </strong>
      {measured ? (
        <p>
          <T>
            Available VRAM at <Var>{time.format(host.sampledAt)}</Var>:{" "}
            <Var>
              {new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
                bytes / 1024 ** 3,
              )}
            </Var>{" "}
            GiB (Host snapshot, not utilization).
          </T>{" "}
          {host.freshness.status === "stale" ? <T>Stale</T> : null}
        </p>
      ) : null}
    </div>
  );
}

export function HostMonitoringTrend({
  environmentId,
  hostSnapshot,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly hostSnapshot: HostResourcesSnapshot | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const id = useId();
  const [metric, setMetric] = useState<TrendMetric>("memory");
  const canRead = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const readableHost = canRead ? environmentId : null;
  const tracked = useEnvironmentQuery(
    readableHost === null
      ? null
      : serverEnvironment.resourceTelemetryHistory({
          environmentId: readableHost,
          input: HOST_RESOURCE_HISTORY_INPUT,
        }),
  );
  const trackedSeries = seriesFromHistory(historyInput(tracked.data), tracked.error !== null);
  const fallbackHost =
    trackedSeries.state !== "ready" && (tracked.isSuccess || tracked.error !== null)
      ? readableHost
      : null;
  const backend = useEnvironmentQuery(
    fallbackHost === null
      ? null
      : serverEnvironment.processResourceHistory({
          environmentId: fallbackHost,
          input: HOST_RESOURCE_HISTORY_INPUT,
        }),
  );
  const backendSeries = seriesFromHistory(
    historyInput(backend.data),
    backend.error !== null || Option.isSome(backend.data?.error ?? Option.none()),
  );
  const backedByTracked = trackedSeries.state === "ready";
  const data = backedByTracked ? trackedSeries : backendSeries;
  const loading =
    readableHost !== null &&
    (tracked.isPending ||
      (!tracked.isSuccess && tracked.error === null) ||
      (fallbackHost !== null &&
        (backend.isPending || (!backend.isSuccess && backend.error === null))));
  const noSamples = trackedSeries.state === "empty" || backendSeries.state === "empty";
  const labels = { memory: gt("Memory"), cpu: gt("CPU"), gpu: gt("GPU") };

  const readAt = metric !== "gpu" ? data.rss?.readAtMs : undefined;
  const readClock = new Intl.DateTimeFormat(locale, { timeStyle: "short", hourCycle: "h23" });
  const refresh = () => {
    if (readableHost === null || loading) return;
    if (fallbackHost !== null) backend.refresh();
    tracked.refresh();
  };

  return (
    <section data-slot="host-monitoring-trend" aria-labelledby={id}>
      <header data-slot="host-trend-heading">
        <h2 id={id}>
          <T>Process resource history</T>
        </h2>
        <div data-slot="host-trend-toolbar">
          {readAt !== undefined ? (
            <time dateTime={new Date(readAt).toISOString()}>
              <T>
                Read at <Var>{readClock.format(readAt)}</Var>
              </T>
            </time>
          ) : null}
          {readableHost !== null && metric !== "gpu" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={loading}
              onClick={refresh}
            >
              <T>Refresh history</T>
            </Button>
          ) : null}
        </div>
      </header>

      <div data-slot="host-trend-metrics">
        <div data-slot="host-trend-controls" role="group" aria-label={gt("Resource metric")}>
          {METRICS.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={metric === item}
              onClick={() => setMetric(item)}
            >
              {labels[item]}
            </button>
          ))}
        </div>
        <span data-slot="host-trend-cadence">
          <T>Recorded · no live sampling</T>
        </span>
      </div>

      {environmentId === null ? (
        <p data-slot="host-trend-empty">
          <T>Connect to this Host to read its resource history.</T>
        </p>
      ) : metric === "gpu" ? (
        <GpuSnapshot host={hostSnapshot} />
      ) : !canRead ? (
        <p data-slot="host-trend-empty">
          <T>This session cannot read this Host's resource history.</T>
        </p>
      ) : data.rss ? (
        <TrendFigure
          key={`${metric}-${data.rss.readAtMs}`}
          metric={metric}
          history={data.rss}
          cpu={data.cpu}
          backedByTracked={backedByTracked}
        />
      ) : (
        <p data-slot="host-trend-empty" role="status">
          {loading ? (
            <T>Reading process history…</T>
          ) : noSamples ? (
            <T>No telemetry samples yet</T>
          ) : (
            <T>Could not read retained resource history.</T>
          )}
        </p>
      )}
    </section>
  );
}
