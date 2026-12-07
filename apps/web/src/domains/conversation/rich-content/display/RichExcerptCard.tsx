import type {
  RichComponentId,
  RichComponentInvalidationReason,
  RichExcerptComponent,
  RichExcerptRange,
  RichUiInvalidatedComponent,
  RichViewId,
} from "@exodus/contracts/content";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { T, useGT, useMessages, Var } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useState } from "react";

import { cn } from "~/ui/cn";
import { ArrowSquareOut, CaretDown, Lock, WarningCircle } from "~/ui/icons";
import { INSTANT_TRANSITION } from "~/ui/motion/motionTokens";

import { RichComponentBoundary } from "../registry/RichComponentBoundary";
import { describeSourceInvalidation, resolveAuthorDisplay } from "./richDisplayFormat";
import "./rich-display.css";
import "./rich-structured.css";

const CITATION_STACK_TRANSITION = {
  duration: 0.22,
  ease: [0.23, 1, 0.32, 1],
} as const;

const CITATION_ROW_TRANSITION = {
  duration: 0.16,
  ease: [0.23, 1, 0.32, 1],
} as const;

const COLLAPSIBLE_SNIPPET_CHAR_THRESHOLD = 140;

export interface RichExcerptJumpTarget {
  readonly viewId: RichViewId;
  readonly componentId: RichComponentId;
  readonly sourceRef: SourceRevisionRef;
  readonly range?: RichExcerptRange | undefined;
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

export interface RichCitationsGroupItem {
  readonly boundaryId: string;
  readonly rawComponentId: string;
  readonly component: RichExcerptComponent;
}

export interface RichCitationsGroupProps {
  readonly items: ReadonlyArray<RichCitationsGroupItem>;
  readonly viewId: RichViewId;
  readonly sourceVersion: number;
  readonly onJumpToSource?: ((target: RichExcerptJumpTarget) => void) | undefined;
  readonly onComponentError?:
    | ((details: {
        readonly componentId: string;
        readonly kind: string | null;
        readonly error: unknown;
      }) => void)
    | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly className?: string | undefined;
}

export function extractSourceInitial(raw: string | null | undefined, fallback = "S"): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  const segments = trimmed.split(/[\\/]/u).filter(Boolean);
  const tail = (segments[segments.length - 1] ?? trimmed).replace(/^src[-_]/iu, "");
  const match = /[\p{L}\p{N}]/u.exec(tail.length > 0 ? tail : trimmed);
  return match ? match[0].toUpperCase() : fallback;
}

function resolveExcerptMonogramSeed(
  component: RichExcerptComponent,
  authorLabel: string | undefined,
): string {
  const sourceId = String(component.sourceRef.sourceId);
  if (/[./\\]/u.test(sourceId)) return sourceId;
  if (component.title && /[./\\]/u.test(component.title)) return component.title;
  if (authorLabel?.trim()) return authorLabel;
  return component.title ?? sourceId;
}

function formatCompactExcerptRange(range: RichExcerptRange | undefined): string | null {
  if (range === undefined) return null;
  if (range.startLine !== undefined && range.endLine !== undefined) {
    return range.startLine === range.endLine
      ? `${range.startLine}`
      : `${range.startLine}\u2013${range.endLine}`;
  }
  if (range.startLine !== undefined) {
    return `${range.startLine}`;
  }
  if (range.startOffset !== undefined && range.endOffset !== undefined) {
    return `${range.startOffset}\u2013${range.endOffset}`;
  }
  if (range.anchor !== undefined) {
    return range.anchor.startsWith("#") ? range.anchor : `#${range.anchor}`;
  }
  return null;
}

function SourceMonogram({
  label,
  circular = false,
  ringed = false,
}: {
  readonly label: string | null | undefined;
  readonly circular?: boolean | undefined;
  readonly ringed?: boolean | undefined;
}) {
  return (
    <span
      aria-hidden="true"
      data-circular={circular ? "true" : undefined}
      data-ringed={ringed ? "true" : undefined}
      data-slot="rich-source-monogram"
    >
      {extractSourceInitial(label)}
    </span>
  );
}

function ExcerptInvalidatedRow({
  reason,
  title,
}: {
  readonly reason: RichComponentInvalidationReason;
  readonly title: string | undefined;
}) {
  const messages = useMessages();
  const invalidationCopy = describeSourceInvalidation(reason, messages);
  const IconComponent =
    reason === "project_grant_revoked" || reason === "unauthorized" ? Lock : WarningCircle;

  return (
    <div data-invalidation-reason={reason} data-slot="rich-excerpt-invalidation" role="status">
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
  const [expanded, setExpanded] = useState(false);
  const snippetId = useId();
  const disclosureLabel = expanded ? gt("Hide details") : gt("Show details");

  const effectiveInvalidation =
    component.kind === "invalidated" ? component.reason : (invalidationReason ?? null);
  const title = component.kind === "excerpt" ? component.title : undefined;
  const accessibleLabel =
    title ??
    (component.kind === "excerpt" ? String(component.sourceRef.sourceId) : gt("Source excerpt"));
  const compactRange =
    component.kind === "excerpt" ? formatCompactExcerptRange(component.range) : null;
  const isCollapsible =
    component.kind === "excerpt" &&
    effectiveInvalidation === null &&
    (component.snippet.length > COLLAPSIBLE_SNIPPET_CHAR_THRESHOLD ||
      component.snippet.includes("\n"));

  return (
    <section
      aria-label={accessibleLabel}
      className={cn(className)}
      data-component-id={component.componentId}
      data-component-kind="excerpt"
      data-expanded={isCollapsible ? (expanded ? "true" : "false") : undefined}
      data-invalidation-reason={effectiveInvalidation ?? undefined}
      data-slot="rich-excerpt-card"
      data-source-revision={String(component.sourceRef.revision)}
      data-state={effectiveInvalidation !== null ? "invalidated" : "ready"}
    >
      {effectiveInvalidation !== null ? (
        <ExcerptInvalidatedRow reason={effectiveInvalidation} title={title} />
      ) : (
        component.kind === "excerpt" && (
          <>
            <div data-slot="rich-excerpt-meta-row">
              <SourceMonogram label={resolveExcerptMonogramSeed(component, authorLabel)} />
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
                {resolveAuthorDisplay(component.author, authorLabel, messages)}
              </span>

              {(isCollapsible || onJumpToSource !== undefined) && (
                <div data-slot="rich-excerpt-actions">
                  {isCollapsible && (
                    <button
                      aria-controls={snippetId}
                      aria-expanded={expanded}
                      aria-label={disclosureLabel}
                      data-slot="rich-excerpt-toggle"
                      onClick={() => setExpanded((current) => !current)}
                      title={disclosureLabel}
                      type="button"
                    >
                      <CaretDown aria-hidden size={12} />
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
                          componentId: component.componentId,
                          sourceRef: component.sourceRef,
                          range: component.range,
                        });
                      }}
                      type="button"
                    >
                      <ArrowSquareOut aria-hidden size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>

            {component.title !== undefined && (
              <h4 data-slot="rich-excerpt-title">{component.title}</h4>
            )}

            <p
              data-clamped={isCollapsible && !expanded ? "true" : undefined}
              data-slot="rich-excerpt-snippet"
              id={isCollapsible ? snippetId : undefined}
            >
              {component.snippet}
            </p>
          </>
        )
      )}
    </section>
  );
}

function RichCitationsGroupRow({
  index,
  component,
  viewId,
  onJumpToSource,
}: {
  readonly index: number;
  readonly component: RichExcerptComponent;
  readonly viewId: RichViewId;
  readonly onJumpToSource: RichCitationsGroupProps["onJumpToSource"];
}) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() === true;
  const [expanded, setExpanded] = useState(false);
  const compactRange = formatCompactExcerptRange(component.range);
  const singleLinePreview = component.snippet.replace(/\s+/gu, " ").trim();
  const primaryLabel = component.title ?? singleLinePreview;

  return (
    <div
      data-component-kind="excerpt"
      data-expanded={expanded ? "true" : "false"}
      data-slot="rich-citations-entry"
      data-source-revision={String(component.sourceRef.revision)}
    >
      <div data-slot="rich-citations-row-bar">
        <button
          aria-expanded={expanded}
          data-slot="rich-citations-row-toggle"
          onClick={() => setExpanded((current) => !current)}
          type="button"
        >
          <span data-ex-tabular="" data-slot="rich-citations-index">
            {index}
          </span>
          <SourceMonogram label={resolveExcerptMonogramSeed(component, undefined)} />
          <span data-slot="rich-citations-primary">{primaryLabel}</span>
          <span data-ex-tabular="" data-slot="rich-citations-meta">
            <span>{component.sourceRef.sourceId}</span>
            {compactRange !== null && <span>{compactRange}</span>}
          </span>
        </button>

        {onJumpToSource !== undefined && (
          <button
            aria-label={gt("Jump to source")}
            data-slot="rich-excerpt-jump"
            onClick={() =>
              onJumpToSource({
                viewId,
                componentId: component.componentId,
                sourceRef: component.sourceRef,
                range: component.range,
              })
            }
            type="button"
          >
            <ArrowSquareOut aria-hidden size={13} />
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            animate={{
              height: "auto",
              opacity: 1,
              transitionEnd: { overflow: "visible" },
            }}
            data-slot="rich-citations-passage-wrap"
            exit={{ height: 0, opacity: 0, overflow: "hidden" }}
            initial={reducedMotion ? false : { height: 0, opacity: 0, overflow: "hidden" }}
            key="passage"
            transition={reducedMotion ? INSTANT_TRANSITION : CITATION_ROW_TRANSITION}
          >
            <p data-slot="rich-excerpt-passage">{component.snippet}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function RichCitationsGroup({
  items,
  viewId,
  sourceVersion,
  onJumpToSource,
  onComponentError,
  defaultExpanded = false,
  className,
}: RichCitationsGroupProps) {
  const reducedMotion = useReducedMotion() === true;
  const listId = useId();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const avatarItems = items.slice(0, 4);

  return (
    <div
      className={cn(className)}
      data-count={String(items.length)}
      data-expanded={expanded ? "true" : "false"}
      data-slot="rich-citations-group"
    >
      <button
        aria-controls={listId}
        aria-expanded={expanded}
        data-slot="rich-citations-trigger"
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        <span aria-hidden="true" data-slot="rich-citations-avatars">
          {avatarItems.map((entry) => (
            <SourceMonogram
              circular
              key={entry.boundaryId}
              label={resolveExcerptMonogramSeed(entry.component, undefined)}
              ringed
            />
          ))}
        </span>
        <span data-ex-tabular="" data-slot="rich-citations-label">
          <T>
            <Var>{items.length}</Var> sources
          </T>
        </span>
        <CaretDown
          aria-hidden
          data-expanded={expanded ? "true" : undefined}
          data-slot="rich-citations-caret"
          size={12}
        />
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            animate={{
              height: "auto",
              opacity: 1,
              transitionEnd: { overflow: "visible" },
            }}
            data-slot="rich-citations-drawer"
            exit={{ height: 0, opacity: 0, overflow: "hidden" }}
            id={listId}
            initial={reducedMotion ? false : { height: 0, opacity: 0, overflow: "hidden" }}
            key="citations-list"
            transition={reducedMotion ? INSTANT_TRANSITION : CITATION_STACK_TRANSITION}
          >
            <ol data-slot="rich-citations-list">
              {items.map((entry, idx) => (
                <li data-slot="rich-citations-list-item" key={entry.boundaryId}>
                  <RichComponentBoundary
                    componentId={entry.boundaryId}
                    kind="excerpt"
                    onError={(error) =>
                      onComponentError?.({
                        componentId: entry.rawComponentId,
                        kind: "excerpt",
                        error,
                      })
                    }
                    resetKeys={[viewId, entry.boundaryId, sourceVersion, entry.component]}
                  >
                    <div data-component-id={entry.boundaryId} data-slot="rich-content-item">
                      <RichCitationsGroupRow
                        component={entry.component}
                        index={idx + 1}
                        onJumpToSource={onJumpToSource}
                        viewId={viewId}
                      />
                    </div>
                  </RichComponentBoundary>
                </li>
              ))}
            </ol>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
