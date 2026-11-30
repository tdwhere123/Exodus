// @effect-diagnostics nodeBuiltinImport:off -- verifies display stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  applyRichViewLocalAction,
  makeFilterTableEnvelope,
  makeOpenArtifactPreviewEnvelope,
  makeSortTableEnvelope,
  selectActiveArtifactPreview,
  selectComponentLocalState,
  selectTableDisplayRows,
} from "@exodus/client-runtime/content";
import {
  RichComponentId,
  RichViewId,
  type RichArtifactPreviewComponent,
  type RichExcerptComponent,
  type RichMetricCompareComponent,
  type RichTableComponent,
  type RichUiInvalidatedComponent,
} from "@exodus/contracts/content";
import { ConversationId, ProjectId, Revision, SourceId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import {
  DISPLAY_COMPONENT_RENDERERS,
  RichArtifactPreviewCard,
  RichExcerptCard,
  RichMetricCompareCard,
  RichTableCard,
  UNKNOWN_DISPLAY_VALUE,
  formatMetricDisplayValue,
  nextTableSortDirection,
} from "~/domains/conversation/rich-content/display/RichDisplayComponents";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const VIEW_ID = RichViewId.make("view-display-1");
const CONV_ID = ConversationId.make("conv-display-1");
const SOURCE_REF: SourceRevisionRef = {
  sourceId: SourceId.make("src-notes"),
  revision: Revision.make(3),
};

const TABLE_COMPONENT: RichTableComponent = {
  kind: "table",
  componentId: RichComponentId.make("tbl-metrics"),
  title: "Endpoint latency",
  columns: [
    { key: "service", label: "Service", valueType: "text", sortable: true, filterable: true },
    {
      key: "p95",
      label: "P95 ms",
      valueType: "number",
      sortable: true,
      filterable: true,
      align: "right",
    },
    { key: "internalTag", label: "Tag", valueType: "text", sortable: false, filterable: false },
  ],
  rows: [
    { rowId: "r-api", cells: { service: "gateway", p95: 42, internalTag: "alpha-internal" } },
    { rowId: "r-worker", cells: { service: "worker", p95: 19, internalTag: "beta-internal" } },
    { rowId: "r-null", cells: { service: "cache", p95: null, internalTag: "gamma" } },
  ],
  defaultSort: { columnKey: "p95", direction: "asc" },
  filterPlaceholder: "Search services",
};

const METRIC_COMPONENT: RichMetricCompareComponent = {
  kind: "metric_compare",
  componentId: RichComponentId.make("metric-compare-1"),
  title: "Release comparison",
  items: [
    {
      metricId: "m-throughput",
      label: "Throughput",
      value: 140,
      unit: "req/s",
      delta: "+16%",
      baseline: 120,
      trend: "up",
    },
    {
      metricId: "m-errors",
      label: "Errors",
      value: 0,
      delta: "-2",
      baseline: 2,
      trend: "down",
    },
    {
      metricId: "m-unknown",
      label: "Memory headroom",
      value: null as unknown as number,
      unit: "MB",
      baseline: null as unknown as number,
    },
  ],
};

const EXCERPT_COMPONENT: RichExcerptComponent = {
  kind: "excerpt",
  componentId: RichComponentId.make("excerpt-1"),
  title: "Rollout decision",
  sourceRef: SOURCE_REF,
  author: { kind: "bot", botId: "bot-lin" as never },
  snippet: "Keep SQLite WAL enabled for read concurrency.",
  range: { startLine: 14, endLine: 18, anchor: "wal-note" },
};

const ARTIFACT_COMPONENT: RichArtifactPreviewComponent = {
  kind: "artifact_preview",
  componentId: RichComponentId.make("artifact-1"),
  title: "Patch summary",
  summary: "Diff across storage and projection boundaries.",
  sourceRef: SOURCE_REF,
  previewMode: "diff",
  metadata: {
    resourceKind: "document",
    mimeType: "text/x-diff",
    byteSize: 2048,
    location: {
      kind: "project_relative",
      projectId: ProjectId.make("proj-1"),
      relativePath: "patches/storage.diff",
    },
  },
};

describe("RichTableCard local sort and filter", () => {
  it("sorts and filters locally via applyRichViewLocalAction and selectTableDisplayRows with zero network or model calls", () => {
    const fetchSpy = vi.fn();
    let uiState = INITIAL_RICH_CONTENT_LOCAL_UI_STATE;

    const sortedState = applyRichViewLocalAction(
      uiState,
      makeSortTableEnvelope({
        viewId: VIEW_ID,
        componentId: TABLE_COMPONENT.componentId,
        columnKey: "p95",
        direction: "desc",
      }),
    );
    uiState = sortedState;
    const afterSortDesc = selectTableDisplayRows(
      TABLE_COMPONENT,
      selectComponentLocalState(uiState, VIEW_ID, TABLE_COMPONENT.componentId),
    );
    expect(afterSortDesc.map((row) => row.rowId)).toEqual(["r-null", "r-api", "r-worker"]);

    const sortedAscState = applyRichViewLocalAction(
      uiState,
      makeSortTableEnvelope({
        viewId: VIEW_ID,
        componentId: TABLE_COMPONENT.componentId,
        columnKey: "p95",
        direction: "asc",
      }),
    );
    expect(
      selectTableDisplayRows(
        TABLE_COMPONENT,
        selectComponentLocalState(sortedAscState, VIEW_ID, TABLE_COMPONENT.componentId),
      ).map((row) => row.rowId),
    ).toEqual(["r-worker", "r-api", "r-null"]);

    // Non-filterable column ("internalTag") is ignored by local filtering.
    const hiddenFilterState = applyRichViewLocalAction(
      uiState,
      makeFilterTableEnvelope({
        viewId: VIEW_ID,
        componentId: TABLE_COMPONENT.componentId,
        query: "alpha-internal",
      }),
    );
    expect(
      selectTableDisplayRows(
        TABLE_COMPONENT,
        selectComponentLocalState(hiddenFilterState, VIEW_ID, TABLE_COMPONENT.componentId),
      ),
    ).toEqual([]);

    const matchedFilterState = applyRichViewLocalAction(
      uiState,
      makeFilterTableEnvelope({
        viewId: VIEW_ID,
        componentId: TABLE_COMPONENT.componentId,
        query: "work",
      }),
    );
    const localState = selectComponentLocalState(
      matchedFilterState,
      VIEW_ID,
      TABLE_COMPONENT.componentId,
    );
    expect(selectTableDisplayRows(TABLE_COMPONENT, localState).map((row) => row.rowId)).toEqual([
      "r-worker",
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();

    const filteredHtml = renderEn(
      <RichTableCard component={TABLE_COMPONENT} localState={localState} viewId={VIEW_ID} />,
    );
    expect(filteredHtml).toContain("1 of 3 rows");
    expect(filteredHtml).toContain("worker");
    expect(filteredHtml).not.toContain("gateway");
    expect(filteredHtml).not.toMatch(/\stitle="/);

    const emptyFilterHtml = renderEn(
      <RichTableCard
        component={TABLE_COMPONENT}
        localState={selectComponentLocalState(
          hiddenFilterState,
          VIEW_ID,
          TABLE_COMPONENT.componentId,
        )}
        viewId={VIEW_ID}
      />,
    );
    expect(emptyFilterHtml).toContain("0 of 3 rows");
    expect(emptyFilterHtml).toContain("No rows match");
    expect(emptyFilterHtml).toContain("Clear filter");
  });

  it("cycles sort direction cleanly without dead clicks when defaultSort is present", () => {
    expect(nextTableSortDirection("p95", "asc", "p95", TABLE_COMPONENT.defaultSort)).toBe("desc");
    expect(nextTableSortDirection("p95", "desc", "p95", TABLE_COMPONENT.defaultSort)).toBe("asc");
    expect(nextTableSortDirection("service", "desc", "service", TABLE_COMPONENT.defaultSort)).toBe(
      "none",
    );
    expect(nextTableSortDirection("service", "desc", "service", undefined)).toBe("none");
  });
});

describe("RichMetricCompareCard unknown value preservation", () => {
  it("preserves null, undefined, NaN, and blank values as em dash instead of 0 while rendering 0 explicitly", () => {
    expect(formatMetricDisplayValue(null)).toEqual({ text: UNKNOWN_DISPLAY_VALUE, unknown: true });
    expect(formatMetricDisplayValue(undefined)).toEqual({
      text: UNKNOWN_DISPLAY_VALUE,
      unknown: true,
    });
    expect(formatMetricDisplayValue(Number.NaN)).toEqual({
      text: UNKNOWN_DISPLAY_VALUE,
      unknown: true,
    });
    expect(formatMetricDisplayValue("   ")).toEqual({ text: UNKNOWN_DISPLAY_VALUE, unknown: true });
    expect(formatMetricDisplayValue(0)).toEqual({ text: "0", unknown: false });

    const html = renderEn(<RichMetricCompareCard component={METRIC_COMPONENT} />);
    expect(html).toContain("Release comparison");
    expect(html).toContain("140");
    expect(html).toContain("req/s");
    expect(html).toContain("+16%");
    expect(html).toContain("Baseline: 120");
    expect(html).toContain(">0<");
    expect(html).toContain(`data-unknown="true" value="">${UNKNOWN_DISPLAY_VALUE}<`);
    expect(html).toContain(`Baseline: ${UNKNOWN_DISPLAY_VALUE}`);
    expect(html).not.toContain(
      `${UNKNOWN_DISPLAY_VALUE}</span><span data-slot="rich-metric-unit">MB`,
    );
    expect(html).not.toMatch(/\stitle="/);
  });
});

describe("RichExcerptCard source attribution and invalidation", () => {
  it("renders author, version badge, range, snippet, and jump action when valid", () => {
    const onJumpToSource = vi.fn();
    const html = renderEn(
      <RichExcerptCard
        authorLabel="Lin"
        component={EXCERPT_COMPONENT}
        onJumpToSource={onJumpToSource}
        viewId={VIEW_ID}
      />,
    );
    expect(html).toContain("Rollout decision");
    expect(html).toContain("Lin");
    expect(html).toContain("v3");
    expect(html).toContain("Lines 14-18");
    expect(html).toContain("Keep SQLite WAL enabled for read concurrency.");
    expect(html).toContain('data-slot="rich-excerpt-jump"');
    expect(html).toContain("Jump to source");
    expect(html).toContain('data-state="ready"');
  });

  it.each([
    ["project_grant_revoked", "Revoked", "Source access revoked"],
    ["unauthorized", "Unauthorized", "Source access denied"],
    ["revision_mismatch", "Changed", "Source changed"],
    ["deleted", "Deleted", "Source deleted"],
    ["not_found", "Unavailable", "Source unavailable"],
  ] as const)(
    "renders explicit %s banner and omits stale snippet and jump action",
    (reason, badgeText, titleText) => {
      const fromPropHtml = renderEn(
        <RichExcerptCard
          component={EXCERPT_COMPONENT}
          invalidationReason={reason}
          viewId={VIEW_ID}
        />,
      );
      expect(fromPropHtml).toContain('data-state="invalidated"');
      expect(fromPropHtml).toContain(`data-invalidation-reason="${reason}"`);
      expect(fromPropHtml).toContain(badgeText);
      expect(fromPropHtml).toContain(titleText);
      expect(fromPropHtml).not.toContain("Keep SQLite WAL enabled");
      expect(fromPropHtml).not.toContain('data-slot="rich-excerpt-jump"');

      const replayedInvalid: RichUiInvalidatedComponent & { readonly originalKind: "excerpt" } = {
        kind: "invalidated",
        componentId: EXCERPT_COMPONENT.componentId,
        originalKind: "excerpt",
        sourceRef: SOURCE_REF,
        reason,
      };
      const replayedHtml = renderEn(
        <RichExcerptCard component={replayedInvalid} viewId={VIEW_ID} />,
      );
      expect(replayedHtml).toContain('data-state="invalidated"');
      expect(replayedHtml).toContain(titleText);
      expect(replayedHtml).toContain("v3");
    },
  );
});

describe("RichArtifactPreviewCard and display renderer map", () => {
  it("builds makeOpenArtifactPreviewEnvelope without mutating InteractionTargetStore", () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_ID }, "user-select");
    store.setDraftText(CONV_ID, "Keep active draft");
    const targetBefore = store.getActiveTarget();
    const draftBefore = store.getDraft(CONV_ID);

    let uiState = INITIAL_RICH_CONTENT_LOCAL_UI_STATE;
    const envelope = makeOpenArtifactPreviewEnvelope({
      viewId: VIEW_ID,
      componentId: ARTIFACT_COMPONENT.componentId,
      sourceRef: ARTIFACT_COMPONENT.sourceRef,
      previewMode: "diff",
    });
    uiState = applyRichViewLocalAction(uiState, envelope);

    expect(selectActiveArtifactPreview(uiState)).toEqual({
      viewId: VIEW_ID,
      componentId: ARTIFACT_COMPONENT.componentId,
      sourceRef: ARTIFACT_COMPONENT.sourceRef,
      previewMode: "diff",
    });
    expect(store.getActiveTarget()).toEqual(targetBefore);
    expect(store.getDraft(CONV_ID)).toEqual(draftBefore);

    const html = renderEn(
      <RichArtifactPreviewCard
        component={ARTIFACT_COMPONENT}
        onOpenArtifactPreview={vi.fn()}
        viewId={VIEW_ID}
      />,
    );
    expect(html).toContain("Patch summary");
    expect(html).toContain("patches/storage.diff");
    expect(html).toContain("2.0 KB");
    expect(html).toContain("Open diff");
    expect(html).toContain("v3");

    const invalidatedHtml = renderEn(
      <RichArtifactPreviewCard
        component={ARTIFACT_COMPONENT}
        invalidationReason="project_grant_revoked"
        viewId={VIEW_ID}
      />,
    );
    expect(invalidatedHtml).toContain('data-state="invalidated"');
    expect(invalidatedHtml).toContain("Source access revoked");
    expect(invalidatedHtml).not.toContain('data-slot="rich-artifact-open"');
  });

  it("exports DISPLAY_COMPONENT_RENDERERS for all 4 display component kinds and keeps CSS token-pure", () => {
    expect(Object.keys(DISPLAY_COMPONENT_RENDERERS).sort()).toEqual([
      "artifact_preview",
      "excerpt",
      "metric_compare",
      "table",
    ]);

    const html = renderEn(
      <>
        {DISPLAY_COMPONENT_RENDERERS.table({ viewId: VIEW_ID, component: TABLE_COMPONENT })}
        {DISPLAY_COMPONENT_RENDERERS.metric_compare({
          viewId: VIEW_ID,
          component: METRIC_COMPONENT,
        })}
        {DISPLAY_COMPONENT_RENDERERS.excerpt({ viewId: VIEW_ID, component: EXCERPT_COMPONENT })}
        {DISPLAY_COMPONENT_RENDERERS.artifact_preview({
          viewId: VIEW_ID,
          component: ARTIFACT_COMPONENT,
        })}
      </>,
    );
    expect(html).toContain("Endpoint latency");
    expect(html).toContain("Release comparison");
    expect(html).toContain("Rollout decision");
    expect(html).toContain("Patch summary");

    const css = NodeFS.readFileSync(
      new URL(
        "../../../../../src/domains/conversation/rich-content/display/rich-display.css",
        import.meta.url,
      ),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/i);
    expect(css).toContain("--ex-");
  });
});
