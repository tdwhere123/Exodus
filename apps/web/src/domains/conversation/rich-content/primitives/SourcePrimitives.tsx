import type { RichArtifactProjectLocation } from "@exodus/client-runtime/content";
import type {
  RichArtifactPreviewMode,
  RichArtifactProps,
  RichComponentId,
  RichExcerptProps,
  RichExcerptRange,
  RichViewId,
} from "@exodus/contracts/content";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { ArrowSquareOut, CaretDown, FileText, GitDiff, Table } from "~/ui/icons";

import {
  describeArtifactLocation,
  formatByteSize,
  resolveAuthorDisplay,
} from "../display/richDisplayFormat";

export interface RichExcerptJumpTarget {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
  readonly range?: RichExcerptRange | undefined;
}

export interface RichCitationsGroupItem {
  readonly slotKey: string;
  readonly rawId: string;
  readonly component: RichExcerptProps;
}

function formatCompactRange(range?: RichExcerptRange): string | null {
  if (!range) return null;
  if (range.startLine !== undefined) {
    return range.endLine !== undefined && range.endLine !== range.startLine
      ? `${range.startLine}\u2013${range.endLine}`
      : `${range.startLine}`;
  }
  if (range.startOffset !== undefined) {
    return range.endOffset !== undefined && range.endOffset !== range.startOffset
      ? `@${range.startOffset}\u2013${range.endOffset}`
      : `@${range.startOffset}`;
  }
  return range.anchor ?? null;
}

function resolveMonogram(component: RichExcerptProps, authorLabel?: string): string {
  const candidate =
    component.title?.trim() ||
    component.sourceLabel?.trim() ||
    authorLabel?.trim() ||
    component.sourceRef.sourceId;
  return candidate.slice(0, 1).toUpperCase();
}

export function PrimitiveExcerpt({
  component,
  viewId,
  authorLabel,
  onJumpToSource,
}: {
  readonly component: RichExcerptProps;
  readonly viewId: RichViewId;
  readonly authorLabel?: string | undefined;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
}) {
  const gt = useGT();
  const snippetId = useId();
  const isCollapsible = component.snippet.length > 220;
  const [expanded, setExpanded] = useState(!isCollapsible);
  const compactRange = formatCompactRange(component.range);

  return (
    <section
      data-slot="rich-excerpt-card"
      data-component-id={component.id}
      data-component-kind="excerpt"
      data-source-revision={String(component.sourceRef.revision)}
    >
      <div data-slot="rich-excerpt-meta-row">
        <span data-slot="rich-excerpt-monogram" aria-hidden="true">
          {resolveMonogram(component, authorLabel)}
        </span>
        <span data-slot="rich-excerpt-source-id">{component.sourceRef.sourceId}</span>
        {compactRange !== null && (
          <span data-ex-tabular="" data-slot="rich-excerpt-range">
            {compactRange}
          </span>
        )}
        <span aria-hidden="true" data-slot="rich-meta-sep">
          ·
        </span>
        <span data-slot="rich-excerpt-author">
          {resolveAuthorDisplay(component.author, authorLabel)}
        </span>
        {(isCollapsible || onJumpToSource !== undefined) && (
          <div data-slot="rich-excerpt-actions">
            {isCollapsible && (
              <button
                aria-controls={snippetId}
                aria-expanded={expanded}
                aria-label={expanded ? gt("Collapse excerpt") : gt("Expand excerpt")}
                data-slot="rich-excerpt-toggle"
                onClick={() => setExpanded((current) => !current)}
                type="button"
              >
                <CaretDown aria-hidden="true" size={12} />
              </button>
            )}
            {onJumpToSource !== undefined && (
              <button
                aria-label={gt("Jump to source")}
                data-slot="rich-excerpt-jump"
                onClick={(event) => {
                  event.stopPropagation();
                  onJumpToSource({
                    viewId,
                    componentId: component.id,
                    sourceRef: component.sourceRef,
                    range: component.range,
                  });
                }}
                type="button"
              >
                <ArrowSquareOut aria-hidden="true" size={13} />
              </button>
            )}
          </div>
        )}
      </div>
      {component.title !== undefined && <h4 data-slot="rich-excerpt-title">{component.title}</h4>}
      <p
        data-clamped={isCollapsible && !expanded ? "true" : undefined}
        data-slot="rich-excerpt-snippet"
        id={isCollapsible ? snippetId : undefined}
      >
        {component.snippet}
      </p>
    </section>
  );
}

export function RichCitationsGroup({
  items,
  viewId,
  authorLabelsByComponentId,
  onJumpToSource,
}: {
  readonly items: ReadonlyArray<RichCitationsGroupItem>;
  readonly viewId: RichViewId;
  readonly authorLabelsByComponentId?: Readonly<Record<string, string | undefined>> | undefined;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
}) {
  const gt = useGT();
  const [groupExpanded, setGroupExpanded] = useState(false);
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(new Set());
  const drawerId = useId();

  return (
    <div data-slot="rich-citations-group">
      <button
        type="button"
        aria-expanded={groupExpanded}
        aria-controls={drawerId}
        data-slot="rich-citations-trigger"
        onClick={() => setGroupExpanded((prev) => !prev)}
      >
        <span data-slot="rich-citations-avatars" aria-hidden="true">
          {items.slice(0, 3).map((item) => (
            <span key={item.slotKey} data-slot="rich-excerpt-monogram">
              {resolveMonogram(item.component, authorLabelsByComponentId?.[item.rawId])}
            </span>
          ))}
        </span>
        <span data-slot="rich-citations-summary">
          <T>
            <Var>{items.length}</Var> sources
          </T>
        </span>
        <CaretDown
          aria-hidden="true"
          size={13}
          data-slot="rich-citations-caret"
          data-expanded={groupExpanded ? "true" : "false"}
        />
      </button>
      {groupExpanded && (
        <div id={drawerId} data-slot="rich-citations-drawer">
          <div data-slot="rich-citations-list">
            {items.map((item, idx) => {
              const expanded = expandedRows.has(item.slotKey);
              const rangeText = formatCompactRange(item.component.range);
              const primaryLabel =
                item.component.title ?? item.component.snippet.replace(/\s+/gu, " ").trim();
              return (
                <div
                  key={item.slotKey}
                  data-slot="rich-content-item"
                  data-component-id={item.component.id}
                >
                  <div
                    data-slot="rich-citations-entry"
                    data-component-kind="excerpt"
                    data-expanded={expanded ? "true" : "false"}
                  >
                    <div data-slot="rich-citations-row-bar">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        data-slot="rich-citations-row-toggle"
                        onClick={() =>
                          setExpandedRows((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.slotKey)) next.delete(item.slotKey);
                            else next.add(item.slotKey);
                            return next;
                          })
                        }
                      >
                        <span data-slot="rich-citations-index">{idx + 1}</span>
                        <span data-slot="rich-citations-primary">{primaryLabel}</span>
                        <span data-slot="rich-citations-meta">
                          <span>{item.component.sourceRef.sourceId}</span>
                          {rangeText && <span data-ex-tabular="">{rangeText}</span>}
                        </span>
                        <CaretDown aria-hidden="true" size={12} />
                      </button>
                      {onJumpToSource !== undefined && (
                        <button
                          type="button"
                          aria-label={gt("Jump to source")}
                          data-slot="rich-excerpt-jump"
                          onClick={() =>
                            onJumpToSource({
                              viewId,
                              componentId: item.component.id,
                              sourceRef: item.component.sourceRef,
                              range: item.component.range,
                            })
                          }
                        >
                          <ArrowSquareOut aria-hidden="true" size={13} />
                        </button>
                      )}
                    </div>
                    {expanded && <p data-slot="rich-excerpt-snippet">{item.component.snippet}</p>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function PrimitiveArtifact({
  component,
  isSelected,
  onOpenArtifactPreview,
}: {
  readonly component: RichArtifactProps;
  readonly isSelected: boolean;
  readonly onOpenArtifactPreview: (mode: RichArtifactPreviewMode) => void;
}) {
  const gt = useGT();
  const mode: RichArtifactPreviewMode = component.previewMode ?? "file";
  const locationText = describeArtifactLocation(component);
  const ModeIcon = mode === "diff" ? GitDiff : mode === "table" ? Table : FileText;

  return (
    <div
      data-slot="rich-artifact-card"
      data-component-id={component.id}
      data-selected={isSelected ? "true" : undefined}
    >
      <div data-slot="rich-artifact-row">
        <span data-slot="rich-artifact-lead" aria-hidden="true">
          <ModeIcon size={15} weight="regular" />
        </span>
        <div data-slot="rich-artifact-body">
          <span data-slot="rich-card-title">
            {component.title ?? locationText ?? component.sourceRef.sourceId}
          </span>
          <span data-slot="rich-artifact-path">
            {locationText ?? component.sourceRef.sourceId}
            {component.metadata?.byteSize !== undefined
              ? ` · ${formatByteSize(component.metadata.byteSize)}`
              : ""}
          </span>
          {component.summary && <p data-slot="rich-artifact-summary">{component.summary}</p>}
        </div>
        <button
          type="button"
          data-slot="rich-artifact-open-btn"
          onClick={() => onOpenArtifactPreview(mode)}
        >
          <span>{gt("Preview")}</span>
          <ArrowSquareOut aria-hidden="true" size={13} />
        </button>
      </div>
    </div>
  );
}

export type { RichArtifactProjectLocation };
