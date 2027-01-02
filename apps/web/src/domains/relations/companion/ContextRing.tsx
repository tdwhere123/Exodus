import { T, useGT, Var } from "gt-react";
import { useId } from "react";
import { observeBreathOpacity } from "~/ui/motion/syncedBreath";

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
  readonly compacting?: boolean;
}

export function formatExactTokenCount(tokens: number): string {
  return INTEGER_FORMATTER.format(Math.round(tokens));
}

export function ContextRing({
  usage,
  size = 14,
  showLabel = true,
  className,
  compacting = false,
}: ContextRingProps) {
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
            data-compacting={compacting || undefined}
            data-slot="context-ring"
            data-tone={metrics.tone}
            role="img"
          />
        }
      >
        <ContextRingGraphic metrics={metrics} size={size} compacting={compacting} />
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
  compacting,
}: {
  readonly compacting: boolean;
  readonly metrics: ContextUsageMetrics;
  readonly size: number;
}) {
  const maskId = useId();
  const segments = size >= 30 ? 32 : 16;
  const unit = RING_CIRCUMFERENCE / segments;
  const pattern = `${unit * 0.67} ${unit * 0.33}`;
  const rotation = `rotate(-90 ${RING_CENTER} ${RING_CENTER})`;
  return (
    <svg
      aria-hidden="true"
      data-slot="context-ring-svg"
      ref={compacting ? observeBreathOpacity : undefined}
      height={size}
      viewBox={`0 0 ${RING_VIEWBOX} ${RING_VIEWBOX}`}
      width={size}
    >
      <defs>
        <mask
          id={maskId}
          style={{ maskType: "alpha" }}
          maskUnits="userSpaceOnUse"
          x={0}
          y={0}
          width={RING_VIEWBOX}
          height={RING_VIEWBOX}
        >
          <circle
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            strokeDasharray={pattern}
            transform={rotation}
          />
        </mask>
      </defs>
      <circle
        cx={RING_CENTER}
        cy={RING_CENTER}
        data-slot="context-ring-track"
        r={RING_RADIUS}
        strokeDasharray={pattern}
        strokeWidth={RING_STROKE}
        transform={rotation}
      />
      {metrics.known && metrics.ratio > 0 ? (
        <circle
          cx={RING_CENTER}
          cy={RING_CENTER}
          data-slot="context-ring-arc"
          r={RING_RADIUS}
          mask={`url(#${maskId})`}
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - metrics.ratio)}
          strokeWidth={RING_STROKE}
          transform={rotation}
        />
      ) : null}
    </svg>
  );
}
