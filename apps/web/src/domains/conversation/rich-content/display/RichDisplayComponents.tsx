import {
  makeOpenArtifactPreviewEnvelope,
  type RichComponentLocalState,
} from "@exodus/client-runtime/content";
import type {
  RichArtifactPreviewComponent,
  RichArtifactPreviewMode,
  RichComponentId,
  RichComponentInvalidationReason,
  RichExcerptComponent,
  RichExcerptRange,
  RichMetricCompareComponent,
  RichMetricItem,
  RichTableComponent,
  RichUiInvalidatedComponent,
  RichViewId,
  RichViewLocalActionEnvelope,
} from "@exodus/contracts/content";
import type { SourceAuthor, SourceRevisionRef } from "@exodus/contracts/source";
import { T, useGT, useMessages, Var } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/ui/cn";
import {
  ArrowDown,
  ArrowSquareOut,
  ArrowUp,
  Columns,
  File,
  FileText,
  Gear,
  GitDiff,
  Image,
  Lock,
  Minus,
  Robot,
  User,
  Warning,
  WarningCircle,
} from "~/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";

import { RichTableCard, type RichTableCardProps } from "./RichTableCard";
import {
  UNKNOWN_DISPLAY_VALUE,
  describeArtifactLocation,
  describeSourceInvalidation,
  formatByteSize,
  formatExcerptRange,
  formatMetricDisplayValue,
  nextTableSortDirection,
  resolveAuthorDisplay,
} from "./richDisplayFormat";
import "./rich-display.css";

export {
  RichTableCard,
  UNKNOWN_DISPLAY_VALUE,
  formatMetricDisplayValue,
  nextTableSortDirection,
  type RichTableCardProps,
};

export type RichOpenArtifactPreviewEnvelope = Extract<
  RichViewLocalActionEnvelope,
  { readonly actionKind: "open_artifact_preview" }
>;

export interface RichExcerptJumpTarget {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
  readonly range?: RichExcerptRange | undefined;
}

export interface RichMetricCompareCardProps {
  readonly component: RichMetricCompareComponent;
  readonly className?: string | undefined;
}

export interface RichExcerptCardProps {
  readonly component:
    | RichExcerptComponent
    | (RichUiInvalidatedComponent & { readonly originalKind: "excerpt" });
  readonly viewId: RichViewId;
  readonly invalidationReason?: RichComponentInvalidationReason | null | undefined;
  readonly authorLabel?: string | undefined;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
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
    | RichMetricCompareComponent
    | RichExcerptComponent
    | RichArtifactPreviewComponent =
    | RichTableComponent
    | RichMetricCompareComponent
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

function SourceInvalidationBanner({
  reason,
  slot,
}: {
  readonly reason: RichComponentInvalidationReason;
  readonly slot: string;
}) {
  const messages = useMessages();
  const detail = describeSourceInvalidation(reason, messages);
  return (
    <Alert data-invalidation-reason={reason} data-slot={slot} variant={detail.variant}>
      {reason === "project_grant_revoked" || reason === "unauthorized" ? (
        <Lock aria-hidden />
      ) : reason === "revision_mismatch" ? (
        <Warning aria-hidden />
      ) : (
        <WarningCircle aria-hidden />
      )}
      <AlertTitle>{detail.title}</AlertTitle>
      <AlertDescription>{detail.description}</AlertDescription>
    </Alert>
  );
}

function MetricTrendDelta({ item }: { readonly item: RichMetricItem }) {
  const gt = useGT();
  if (item.delta === undefined) return null;
  const formatted = formatMetricDisplayValue(item.delta);
  if (formatted.unknown) return null;
  const trend = item.trend ?? "neutral";
  const label =
    trend === "up"
      ? gt("Delta up {delta}", { delta: formatted.text })
      : trend === "down"
        ? gt("Delta down {delta}", { delta: formatted.text })
        : gt("Delta {delta}", { delta: formatted.text });
  return (
    <span aria-label={label} data-slot="rich-metric-delta" data-trend={trend}>
      {trend === "up" ? (
        <ArrowUp aria-hidden size={11} />
      ) : trend === "down" ? (
        <ArrowDown aria-hidden size={11} />
      ) : (
        <Minus aria-hidden size={11} />
      )}
      <span>{formatted.text}</span>
    </span>
  );
}

export function RichMetricCompareCard({ component, className }: RichMetricCompareCardProps) {
  const gt = useGT();
  const hasBaseline = component.items.some((item) => "baseline" in item);
  return (
    <section
      aria-label={component.title ?? gt("Metric comparison")}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="metric_compare"
      data-slot="rich-display-card"
    >
      {component.title !== undefined && (
        <div data-slot="rich-card-header">
          <h4 data-slot="rich-card-title">{component.title}</h4>
        </div>
      )}
      <div data-slot="rich-metric-grid">
        {component.items.map((item, index) => {
          const metricValue = formatMetricDisplayValue(
            (item as { readonly value: string | number | null | undefined }).value,
          );
          const baselineValue = formatMetricDisplayValue(
            (item as { readonly baseline?: string | number | null | undefined }).baseline,
          );
          return (
            <div data-slot="rich-metric-item" key={item.metricId ?? `${item.label}-${index}`}>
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

function AuthorBadgeIcon({ author }: { readonly author: SourceAuthor }) {
  switch (author.kind) {
    case "bot":
      return <Robot aria-hidden size={13} />;
    case "user":
      return <User aria-hidden size={13} />;
    case "system":
      return <Gear aria-hidden size={13} />;
  }
}

export function RichExcerptCard({
  component,
  viewId,
  invalidationReason,
  authorLabel,
  onJumpToSource,
  className,
}: RichExcerptCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const effectiveInvalidation =
    component.kind === "invalidated" ? component.reason : (invalidationReason ?? null);
  const title = component.kind === "excerpt" ? component.title : undefined;
  const rangeText =
    component.kind === "excerpt" && component.range !== undefined
      ? formatExcerptRange(component.range, messages)
      : null;

  return (
    <section
      aria-label={title ?? gt("Source excerpt")}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="excerpt"
      data-invalidation-reason={effectiveInvalidation ?? undefined}
      data-slot="rich-display-card"
      data-state={effectiveInvalidation !== null ? "invalidated" : "ready"}
    >
      <div data-slot="rich-card-header">
        <div data-slot="rich-card-heading">
          {title !== undefined && <h4 data-slot="rich-card-title">{title}</h4>}
          {component.kind === "excerpt" && (
            <span data-slot="rich-excerpt-author">
              <AuthorBadgeIcon author={component.author} />
              <span>{resolveAuthorDisplay(component.author, authorLabel, messages)}</span>
            </span>
          )}
          <Badge data-slot="rich-excerpt-version" size="sm" variant="outline">
            {gt("v{revision}", { revision: component.sourceRef.revision })}
          </Badge>
          {rangeText !== null && (
            <span data-ex-tabular="" data-slot="rich-card-meta">
              {rangeText}
            </span>
          )}
          {effectiveInvalidation !== null && (
            <Badge
              size="sm"
              variant={
                effectiveInvalidation === "revision_mismatch" ||
                effectiveInvalidation === "not_found"
                  ? "warning"
                  : "error"
              }
            >
              {describeSourceInvalidation(effectiveInvalidation, messages).badge}
            </Badge>
          )}
        </div>
        {effectiveInvalidation === null && component.kind === "excerpt" && (
          <Button
            data-slot="rich-excerpt-jump"
            disabled={onJumpToSource === undefined}
            onClick={() =>
              onJumpToSource?.({
                viewId,
                componentId: component.componentId,
                sourceRef: component.sourceRef,
                range: component.range,
              })
            }
            size="xs"
            variant="ghost-muted"
          >
            <T>Jump to source</T>
            <ArrowSquareOut aria-hidden />
          </Button>
        )}
      </div>

      {effectiveInvalidation !== null ? (
        <SourceInvalidationBanner reason={effectiveInvalidation} slot="rich-excerpt-invalidation" />
      ) : component.kind === "excerpt" ? (
        <blockquote data-slot="rich-excerpt-snippet">{component.snippet}</blockquote>
      ) : null}
    </section>
  );
}

function ArtifactPreviewModeIcon({
  previewMode,
  resourceKind,
}: {
  readonly previewMode: RichArtifactPreviewMode;
  readonly resourceKind?:
    | NonNullable<RichArtifactPreviewComponent["metadata"]>["resourceKind"]
    | undefined;
}) {
  if (previewMode === "diff") return <GitDiff aria-hidden size={16} />;
  if (previewMode === "table" || resourceKind === "table") return <Columns aria-hidden size={16} />;
  if (resourceKind === "image") return <Image aria-hidden size={16} />;
  if (resourceKind === "text" || resourceKind === "document") {
    return <FileText aria-hidden size={16} />;
  }
  return <File aria-hidden size={16} />;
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
  const cardTitle =
    component.kind === "artifact_preview"
      ? (component.title ?? locationLabel ?? gt("Artifact preview"))
      : gt("Artifact preview");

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
      data-state={effectiveInvalidation !== null ? "invalidated" : "ready"}
    >
      {effectiveInvalidation !== null ? (
        <>
          <div data-slot="rich-card-header">
            <div data-slot="rich-card-heading">
              <h4 data-slot="rich-card-title">{cardTitle}</h4>
              <Badge size="sm" variant="outline">
                {gt("v{revision}", { revision: component.sourceRef.revision })}
              </Badge>
            </div>
          </div>
          <SourceInvalidationBanner
            reason={effectiveInvalidation}
            slot="rich-artifact-invalidation"
          />
        </>
      ) : (
        component.kind === "artifact_preview" && (
          <div data-slot="rich-artifact-row">
            <div data-slot="rich-artifact-lead">
              <span data-slot="rich-artifact-icon">
                <ArtifactPreviewModeIcon
                  previewMode={previewMode}
                  resourceKind={component.metadata?.resourceKind}
                />
              </span>
              <div data-slot="rich-artifact-body">
                <div data-slot="rich-card-heading">
                  <h4 data-slot="rich-card-title">{cardTitle}</h4>
                  <Badge size="sm" variant="secondary">
                    {previewMode === "diff"
                      ? gt("Diff")
                      : previewMode === "table"
                        ? gt("Table")
                        : gt("Preview")}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    {gt("v{revision}", { revision: component.sourceRef.revision })}
                  </Badge>
                </div>
                {component.summary !== undefined && (
                  <p data-slot="rich-artifact-summary">{component.summary}</p>
                )}
                <div data-ex-tabular="" data-slot="rich-card-meta">
                  {locationLabel !== null && <span>{locationLabel}</span>}
                  {component.metadata?.mimeType !== undefined && (
                    <span>{component.metadata.mimeType}</span>
                  )}
                  {component.metadata?.byteSize !== undefined && (
                    <span>{formatByteSize(component.metadata.byteSize)}</span>
                  )}
                </div>
              </div>
            </div>
            <Button
              data-slot="rich-artifact-open"
              disabled={onOpenArtifactPreview === undefined && onLocalAction === undefined}
              onClick={handleOpen}
              size="xs"
              variant="outline"
            >
              {previewMode === "diff" ? (
                <T>Open diff</T>
              ) : previewMode === "table" ? (
                <T>Open table</T>
              ) : (
                <T>Open preview</T>
              )}
              <ArrowSquareOut aria-hidden />
            </Button>
          </div>
        )
      )}
    </section>
  );
}

export const DISPLAY_COMPONENT_RENDERERS: {
  readonly table: (props: RichDisplayComponentRendererProps<RichTableComponent>) => ReactNode;
  readonly metric_compare: (
    props: RichDisplayComponentRendererProps<RichMetricCompareComponent>,
  ) => ReactNode;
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
  metric_compare: (props) => (
    <RichMetricCompareCard className={props.className} component={props.component} />
  ),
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
