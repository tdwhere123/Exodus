import { T, useGT, Var } from "gt-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import {
  type BotContextUsage,
  type ContextUsageMetrics,
  resolveContextUsageMetrics,
} from "./companionTypes";
import "./companion.css";

const RING_VIEWBOX = 14;
const RING_CENTER = 7;
const RING_RADIUS = 5.25;
const RING_STROKE = 1.75;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const INTEGER_FORMATTER = new Intl.NumberFormat("en-US");
// oxlint-disable-next-line exodus/no-em-dash-copy -- numeric placeholder for unknown context usage
const UNKNOWN_USAGE_PLACEHOLDER = "—";

export interface ContextRingProps {
  readonly usage: BotContextUsage | null | undefined;
  readonly size?: number;
  readonly showLabel?: boolean;
  readonly className?: string;
}

export function formatExactTokenCount(tokens: number): string {
  return INTEGER_FORMATTER.format(Math.round(tokens));
}

export function ContextRing({ usage, size = 14, showLabel = true, className }: ContextRingProps) {
  const gt = useGT();
  const metrics = resolveContextUsageMetrics(usage);
  const label = metrics.known
    ? gt("{percent}%", { percent: metrics.percent })
    : UNKNOWN_USAGE_PLACEHOLDER;
  const used = metrics.known ? formatExactTokenCount(metrics.usedTokens) : "";
  const limit = metrics.known ? formatExactTokenCount(metrics.limitTokens) : "";
  const ariaLabel = metrics.known
    ? gt("Context usage {percent} percent, {used} of {limit} tokens", {
        percent: metrics.percent,
        used,
        limit,
      })
    : gt("Context usage unavailable");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={ariaLabel}
            className={className}
            data-known={metrics.known}
            data-slot="context-ring"
            data-tone={metrics.tone}
            role="img"
          />
        }
      >
        <ContextRingGraphic metrics={metrics} size={size} />
        {showLabel ? (
          <span data-ex-tabular="" data-slot="context-ring-label">
            {label}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="top" variant="glass">
        <div data-slot="context-ring-tooltip">
          {metrics.known ? (
            <>
              <span>
                <T>
                  Context · <Var>{label}</Var>
                </T>
              </span>
              <span data-slot="context-ring-tooltip-detail">
                <T>
                  <Var>{used}</Var> / <Var>{limit}</Var> tokens
                </T>
              </span>
            </>
          ) : (
            <span>
              <T>Context usage unavailable</T>
            </span>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function ContextRingGraphic({
  metrics,
  size,
}: {
  readonly metrics: ContextUsageMetrics;
  readonly size: number;
}) {
  return (
    <svg
      aria-hidden="true"
      data-slot="context-ring-svg"
      height={size}
      viewBox={`0 0 ${RING_VIEWBOX} ${RING_VIEWBOX}`}
      width={size}
    >
      <circle
        cx={RING_CENTER}
        cy={RING_CENTER}
        data-slot="context-ring-track"
        r={RING_RADIUS}
        strokeDasharray={metrics.known ? undefined : "2.2 2.2"}
        strokeWidth={RING_STROKE}
      />
      {metrics.known && metrics.ratio > 0 ? (
        <circle
          cx={RING_CENTER}
          cy={RING_CENTER}
          data-slot="context-ring-arc"
          r={RING_RADIUS}
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - metrics.ratio)}
          strokeWidth={RING_STROKE}
          transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
        />
      ) : null}
    </svg>
  );
}
