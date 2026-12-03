import {
  makeOpenArtifactPreviewEnvelope,
  type RichComponentLocalState,
} from "@exodus/client-runtime/content";
import type {
  RichArtifactPreviewComponent,
  RichArtifactPreviewMode,
  RichChartComponent,
  RichComponentInvalidationReason,
  RichExcerptComponent,
  RichMetricCompareComponent,
  RichMetricItem,
  RichSpecSheetComponent,
  RichStepsComponent,
  RichTableComponent,
  RichUiInvalidatedComponent,
  RichViewId,
  RichViewLocalActionEnvelope,
} from "@exodus/contracts/content";
import { T, useGT, useMessages, Var } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/ui/cn";
import { ArrowSquareOut, Lock, TrendDown, TrendUp, WarningCircle } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import { RichChartCard, type RichChartCardProps } from "./RichChartCard";
import {
  RichExcerptCard,
  extractSourceInitial,
  type RichCitationsGroupItem,
  type RichCitationsGroupProps,
  type RichExcerptCardProps,
  type RichExcerptJumpTarget,
} from "./RichExcerptCard";
import { RichSpecSheetCard, type RichSpecSheetCardProps } from "./RichSpecSheetCard";
import { RichStepsCard, type RichStepsCardProps } from "./RichStepsCard";
import { RichTableCard, type RichTableCardProps } from "./RichTableCard";
import {
  UNKNOWN_DISPLAY_VALUE,
  describeArtifactLocation,
  describeSourceInvalidation,
  formatByteSize,
  formatMetricDisplayValue,
  nextTableSortDirection,
} from "./richDisplayFormat";
import "./rich-display.css";

export {
  RichChartCard,
  RichExcerptCard,
  RichSpecSheetCard,
  RichStepsCard,
  RichTableCard,
  UNKNOWN_DISPLAY_VALUE,
  extractSourceInitial,
  formatMetricDisplayValue,
  nextTableSortDirection,
  type RichChartCardProps,
  type RichCitationsGroupItem,
  type RichCitationsGroupProps,
  type RichExcerptCardProps,
  type RichExcerptJumpTarget,
  type RichSpecSheetCardProps,
  type RichStepsCardProps,
  type RichTableCardProps,
};

export type RichOpenArtifactPreviewEnvelope = Extract<
  RichViewLocalActionEnvelope,
  { readonly actionKind: "open_artifact_preview" }
>;

export interface RichMetricCompareCardProps {
  readonly component: RichMetricCompareComponent;
  readonly className?: string | undefined;
}

export interface RichArtifactPreviewCardProps {
  readonly component:
    | RichArtifactPreviewComponent
    | (RichUiInvalidatedComponent & { readonly originalKind: "artifact_preview" });
  readonly viewId: RichViewId;
  readonly invalidationReason?: RichComponentInvalidationReason | null | undefined;
  readonly onLocalAction?: ((envelope: RichViewLocalActionEnvelope) => void) | undefined;
  readonly onOpenArtifactPreview?:
    | ((envelope: RichOpenArtifactPreviewEnvelope) => void)
    | undefined;
  readonly className?: string | undefined;
}

export interface RichDisplayComponentRendererProps<
  Component extends
    | RichTableComponent
    | RichChartComponent
    | RichMetricCompareComponent
    | RichSpecSheetComponent
    | RichStepsComponent
    | RichExcerptComponent
    | RichArtifactPreviewComponent =
    | RichTableComponent
    | RichChartComponent
    | RichMetricCompareComponent
    | RichSpecSheetComponent
    | RichStepsComponent
    | RichExcerptComponent
    | RichArtifactPreviewComponent,
> {
  readonly viewId: RichViewId;
  readonly component: Component;
  readonly localState?: RichComponentLocalState | undefined;
  readonly onLocalAction?: ((envelope: RichViewLocalActionEnvelope) => void) | undefined;
  readonly invalidationReason?: RichComponentInvalidationReason | null | undefined;
  readonly authorLabel?: string | undefined;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
  readonly onOpenArtifactPreview?:
    | ((envelope: RichOpenArtifactPreviewEnvelope) => void)
    | undefined;
  readonly className?: string | undefined;
}

function InvalidatedSourceNotice({
  reason,
  title,
  slot,
}: {
  readonly reason: RichComponentInvalidationReason;
  readonly title?: string | undefined;
  readonly slot: string;
}) {
  const messages = useMessages();
  const invalidationCopy = describeSourceInvalidation(reason, messages);
  const IconComponent =
    reason === "project_grant_revoked" || reason === "unauthorized" ? Lock : WarningCircle;

  return (
    <div data-invalidation-reason={reason} data-slot={slot} role="status">
      <IconComponent aria-hidden data-slot="rich-invalidated-icon" size={15} />
      <div data-slot="rich-invalidated-copy">
        {title !== undefined && (
          <>
            <span data-slot="rich-invalidated-title">{title}</span>
            <span aria-hidden="true" data-slot="rich-meta-sep">
              ·
            </span>
          </>
        )}
        <span data-slot="rich-invalidated-detail">{invalidationCopy.description}</span>
      </div>
    </div>
  );
}

function stripLeadingDeltaGlyph(raw: string): string {
  const stripped = raw.replace(/^[↑↓↗↘]\s*/u, "").trim();
  return stripped.length > 0 ? stripped : raw;
}

function MetricTrendDelta({ item }: { readonly item: RichMetricItem }) {
  const gt = useGT();
  if (item.delta === undefined) return null;
  const formatted = formatMetricDisplayValue(item.delta);
  if (formatted.unknown) return null;
  const deltaText = stripLeadingDeltaGlyph(formatted.text);
  const trend = item.trend ?? "neutral";
  const label =
    trend === "up"
      ? gt("Delta up {delta}", { delta: deltaText })
      : trend === "down"
        ? gt("Delta down {delta}", { delta: deltaText })
        : gt("Delta {delta}", { delta: deltaText });
  return (
    <span aria-label={label} data-slot="rich-metric-delta" data-trend={trend}>
      {trend === "up" && <TrendUp aria-hidden size={11} />}
      {trend === "down" && <TrendDown aria-hidden size={11} />}
      <span>{deltaText}</span>
    </span>
  );
}

function computeMetricProportion(
  item: RichMetricItem,
  allSameUnit: boolean,
  cardMaxPositive: number,
): number | null {
  const rawValue = (item as { readonly value: string | number | null | undefined }).value;
  if (typeof rawValue !== "number" || !Number.isFinite(rawValue)) return null;
  const rawBaseline = (item as { readonly baseline?: string | number | null | undefined }).baseline;
  if (!allSameUnit && typeof rawBaseline === "number" && Number.isFinite(rawBaseline)) {
    const denom = Math.max(rawValue, rawBaseline, 0);
    return denom > 0 ? Math.max(0, Math.min(1, rawValue / denom)) : 0;
  }
  return cardMaxPositive > 0 ? Math.max(0, Math.min(1, rawValue / cardMaxPositive)) : 0;
}

function buildKeyedMetrics(
  items: ReadonlyArray<RichMetricItem>,
): ReadonlyArray<{ readonly item: RichMetricItem; readonly metricKey: string }> {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const base = item.metricId ?? item.label;
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return { item, metricKey: seen === 1 ? base : `${base}#${seen}` };
  });
}

export function RichMetricCompareCard({ component, className }: RichMetricCompareCardProps) {
  const gt = useGT();
  const hasBaseline = component.items.some((item) => "baseline" in item);
  const firstUnit = component.items[0]?.unit;
  const allSameUnit = component.items.every((item) => item.unit === firstUnit);

  let cardMaxPositive = 0;
  for (const entry of component.items) {
    const entryValue = (entry as { readonly value: string | number | null | undefined }).value;
    if (
      typeof entryValue === "number" &&
      Number.isFinite(entryValue) &&
      entryValue > cardMaxPositive
    ) {
      cardMaxPositive = entryValue;
    }
    const entryBaseline = (entry as { readonly baseline?: string | number | null | undefined })
      .baseline;
    if (
      typeof entryBaseline === "number" &&
      Number.isFinite(entryBaseline) &&
      entryBaseline > cardMaxPositive
    ) {
      cardMaxPositive = entryBaseline;
    }
  }

  const headingTitle = component.title ?? gt("Metric comparison");
  const keyedItems = buildKeyedMetrics(component.items);

  return (
    <section
      aria-label={headingTitle}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="metric_compare"
      data-slot="rich-display-card"
    >
      <div data-slot="rich-card-header">
        <div data-slot="rich-card-heading">
          <h4 data-slot="rich-card-title">{headingTitle}</h4>
        </div>
      </div>
      <div data-slot="rich-metric-grid">
        {keyedItems.map(({ item, metricKey }) => {
          const metricValue = formatMetricDisplayValue(
            (item as { readonly value: string | number | null | undefined }).value,
          );
          const baselineValue = formatMetricDisplayValue(
            (item as { readonly baseline?: string | number | null | undefined }).baseline,
          );
          const proportion = computeMetricProportion(item, allSameUnit, cardMaxPositive);

          return (
            <div data-slot="rich-metric-item" key={metricKey}>
              <span data-slot="rich-metric-label">{item.label}</span>
              <div data-slot="rich-metric-value-row">
                <data
                  data-ex-tabular=""
                  data-slot="rich-metric-value"
                  data-unknown={metricValue.unknown ? "true" : undefined}
                  value={metricValue.unknown ? "" : metricValue.text}
                >
                  {metricValue.text}
                  {!metricValue.unknown && item.unit !== undefined && (
                    <span data-slot="rich-metric-unit">{item.unit}</span>
                  )}
                </data>
                <MetricTrendDelta item={item} />
              </div>
              {proportion !== null && (
                <div aria-hidden="true" data-slot="rich-metric-bar">
                  <div
                    data-slot="rich-metric-bar-fill"
                    style={{ inlineSize: `${Math.round(proportion * 1000) / 10}%` }}
                  />
                </div>
              )}
              {hasBaseline && (
                <span data-ex-tabular="" data-slot="rich-metric-baseline">
                  <T>
                    Baseline: <Var>{baselineValue.text}</Var>
                  </T>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function RichArtifactPreviewCard({
  component,
  viewId,
  invalidationReason,
  onLocalAction,
  onOpenArtifactPreview,
  className,
}: RichArtifactPreviewCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const effectiveInvalidation =
    component.kind === "invalidated" ? component.reason : (invalidationReason ?? null);
  const previewMode: RichArtifactPreviewMode =
    component.kind === "artifact_preview" ? (component.previewMode ?? "file") : "file";
  const locationLabel =
    component.kind === "artifact_preview" ? describeArtifactLocation(component, messages) : null;
  const explicitTitle = component.kind === "artifact_preview" ? component.title : undefined;
  const cardTitle =
    component.kind === "artifact_preview"
      ? (component.title ?? locationLabel ?? gt("Artifact preview"))
      : gt("Artifact preview");
  const showLocationMeta = explicitTitle !== undefined && locationLabel !== null;
  const byteSizeLabel =
    component.kind === "artifact_preview" && component.metadata?.byteSize !== undefined
      ? formatByteSize(component.metadata.byteSize)
      : null;

  const handleOpen = () => {
    if (effectiveInvalidation !== null) return;
    const envelope = makeOpenArtifactPreviewEnvelope({
      viewId,
      componentId: component.componentId,
      sourceRef: component.sourceRef,
      previewMode,
    }) as RichOpenArtifactPreviewEnvelope;
    onOpenArtifactPreview?.(envelope);
    onLocalAction?.(envelope);
  };

  return (
    <section
      aria-label={cardTitle}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="artifact_preview"
      data-invalidation-reason={effectiveInvalidation ?? undefined}
      data-preview-mode={previewMode}
      data-slot="rich-display-card"
      data-source-revision={String(component.sourceRef.revision)}
      data-state={effectiveInvalidation !== null ? "invalidated" : "ready"}
    >
      {effectiveInvalidation !== null ? (
        <InvalidatedSourceNotice
          reason={effectiveInvalidation}
          slot="rich-artifact-invalidation"
          title={explicitTitle ?? locationLabel ?? undefined}
        />
      ) : (
        component.kind === "artifact_preview" && (
          <div data-slot="rich-artifact-row">
            <div data-slot="rich-artifact-lead">
              <div data-slot="rich-artifact-body">
                <div data-slot="rich-card-heading">
                  <h4 data-slot="rich-card-title">{cardTitle}</h4>
                </div>
                {component.summary !== undefined && (
                  <p data-slot="rich-artifact-summary">{component.summary}</p>
                )}
                {(showLocationMeta || byteSizeLabel !== null) && (
                  <div data-ex-tabular="" data-slot="rich-card-meta">
                    {showLocationMeta && (
                      <span data-slot="rich-artifact-path">{locationLabel}</span>
                    )}
                    {showLocationMeta && byteSizeLabel !== null && (
                      <span aria-hidden="true" data-slot="rich-meta-sep">
                        ·
                      </span>
                    )}
                    {byteSizeLabel !== null && <span>{byteSizeLabel}</span>}
                  </div>
                )}
              </div>
            </div>
            <Button
              data-slot="rich-artifact-open"
              disabled={onOpenArtifactPreview === undefined && onLocalAction === undefined}
              onClick={handleOpen}
              size="xs"
              variant="secondary"
            >
              {previewMode === "diff" ? (
                <T>Open diff</T>
              ) : previewMode === "table" ? (
                <T>Open table</T>
              ) : (
                <T>Open preview</T>
              )}
              <ArrowSquareOut aria-hidden size={13} />
            </Button>
          </div>
        )
      )}
    </section>
  );
}

export const DISPLAY_COMPONENT_RENDERERS: {
  readonly table: (props: RichDisplayComponentRendererProps<RichTableComponent>) => ReactNode;
  readonly chart: (props: RichDisplayComponentRendererProps<RichChartComponent>) => ReactNode;
  readonly metric_compare: (
    props: RichDisplayComponentRendererProps<RichMetricCompareComponent>,
  ) => ReactNode;
  readonly spec_sheet: (
    props: RichDisplayComponentRendererProps<RichSpecSheetComponent>,
  ) => ReactNode;
  readonly steps: (props: RichDisplayComponentRendererProps<RichStepsComponent>) => ReactNode;
  readonly excerpt: (props: RichDisplayComponentRendererProps<RichExcerptComponent>) => ReactNode;
  readonly artifact_preview: (
    props: RichDisplayComponentRendererProps<RichArtifactPreviewComponent>,
  ) => ReactNode;
} = {
  table: (props) => (
    <RichTableCard
      className={props.className}
      component={props.component}
      localState={props.localState}
      onLocalAction={props.onLocalAction}
      viewId={props.viewId}
    />
  ),
  chart: (props) => <RichChartCard className={props.className} component={props.component} />,
  metric_compare: (props) => (
    <RichMetricCompareCard className={props.className} component={props.component} />
  ),
  spec_sheet: (props) => (
    <RichSpecSheetCard className={props.className} component={props.component} />
  ),
  steps: (props) => <RichStepsCard className={props.className} component={props.component} />,
  excerpt: (props) => (
    <RichExcerptCard
      authorLabel={props.authorLabel}
      className={props.className}
      component={props.component}
      invalidationReason={props.invalidationReason}
      onJumpToSource={props.onJumpToSource}
      viewId={props.viewId}
    />
  ),
  artifact_preview: (props) => (
    <RichArtifactPreviewCard
      className={props.className}
      component={props.component}
      invalidationReason={props.invalidationReason}
      onLocalAction={props.onLocalAction}
      onOpenArtifactPreview={props.onOpenArtifactPreview}
      viewId={props.viewId}
    />
  ),
};
