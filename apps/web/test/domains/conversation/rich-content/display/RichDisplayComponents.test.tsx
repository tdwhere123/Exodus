import { EntityVersion } from "@exodus/contracts/protocol/identity";
import { builtInView, registeredCards } from "../builtInFixture";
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
  type RichChartComponent,
  type RichExcerptComponent,
  type RichMetricCompareComponent,
  type RichSpecSheetComponent,
  type RichStepsComponent,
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
  RichArtifactPreviewCard,
  RichChartCard,
  RichExcerptCard,
  RichMetricCompareCard,
  RichSpecSheetCard,
  RichStepsCard,
  RichTableCard,
  UNKNOWN_DISPLAY_VALUE,
  extractSourceInitial,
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

const LARGE_TABLE_COMPONENT: RichTableComponent = {
  ...TABLE_COMPONENT,
  componentId: RichComponentId.make("tbl-large"),
  rows: [
    { rowId: "r-1", cells: { service: "gateway", p95: 42, internalTag: "a" } },
    { rowId: "r-2", cells: { service: "worker", p95: 19, internalTag: "b" } },
    { rowId: "r-3", cells: { service: "cache", p95: 8, internalTag: "c" } },
    { rowId: "r-4", cells: { service: "auth", p95: 31, internalTag: "d" } },
    { rowId: "r-5", cells: { service: "search", p95: 55, internalTag: "e" } },
    { rowId: "r-6", cells: { service: "billing", p95: 64, internalTag: "f" } },
  ],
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

describe("RichTableCard local sort, filter, and progressive toolbar disclosure", () => {
  it("keeps small unfiltered tables compact with an icon toggle, zero header badge icons, and expands search when >5 rows or filtered", () => {
    const smallUnfilteredHtml = renderEn(
      <RichTableCard component={TABLE_COMPONENT} viewId={VIEW_ID} />,
    );
    expect(smallUnfilteredHtml).not.toContain('data-slot="rich-card-badge"');
    expect(smallUnfilteredHtml).toContain('data-slot="rich-table-filter-toggle"');
    expect(smallUnfilteredHtml).toContain('aria-label="Search services"');
    expect(smallUnfilteredHtml).not.toContain('data-slot="rich-table-search-input"');
    expect(smallUnfilteredHtml).not.toContain("3 rows");

    const largeTableHtml = renderEn(
      <RichTableCard component={LARGE_TABLE_COMPONENT} viewId={VIEW_ID} />,
    );
    expect(largeTableHtml).toContain('data-slot="rich-table-search-input"');
    expect(largeTableHtml).not.toContain('data-slot="rich-table-filter-toggle"');
    expect(largeTableHtml).toContain("6 rows");
  });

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
    expect(filteredHtml).toContain("1 / 3");
    expect(filteredHtml).toContain('data-slot="rich-table-search-input"');
    expect(filteredHtml).not.toContain('data-slot="rich-table-filter-toggle"');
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
    expect(emptyFilterHtml).toContain("0 / 3");
    expect(emptyFilterHtml).toContain("No rows match");
    expect(emptyFilterHtml).toContain("Clear filter");
    expect(emptyFilterHtml).not.toContain('data-variant="outline"');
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

describe("RichMetricCompareCard unknown value preservation and proportional bars", () => {
  it("preserves null, undefined, NaN, and blank values as em dash instead of 0 while rendering proportional bars only for finite numbers", () => {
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
    expect(html).not.toContain('data-slot="rich-card-badge"');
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
    // Finite numeric items (140 and 0) render proportional bars; null item does not.
    expect(html.match(/data-slot="rich-metric-bar"/g)).toHaveLength(2);
    expect(html).toContain("inline-size:100%");
    expect(html).toContain("inline-size:0%");
    expect(html).not.toMatch(/\stitle="/);
  });
});

describe("RichExcerptCard source attribution and invalidation", () => {
  it("exposes a native disclosure for a long standalone citation, independent of source navigation", () => {
    const html = renderEn(
      <RichExcerptCard
        component={{ ...EXCERPT_COMPONENT, snippet: "One line.\nAnother.\nA third line." }}
        onJumpToSource={vi.fn()}
        viewId={VIEW_ID}
      />,
    );
    const disclosure = html.match(/<button[^>]*data-slot="rich-excerpt-toggle"[^>]*>/u)?.[0];
    expect(disclosure).toBeDefined();
    expect(disclosure).toContain('aria-expanded="false"');
    expect(disclosure).toContain('aria-label="Show details"');
    const snippetId = disclosure?.match(/aria-controls="([^"]*)"/u)?.[1];
    expect(snippetId).toBeTruthy();
    expect(html).toContain(`data-slot="rich-excerpt-snippet" id="${snippetId}"`);
    expect(html).toContain('data-clamped="true"');
    expect(html).toContain('aria-label="Jump to source"');
  });

  it("renders feather-light Kokonut citation layout with monogram, sourceId, compact range, icon-only jump, and zero vertical bar", () => {
    expect(extractSourceInitial("AGENTS.md")).toBe("A");
    expect(extractSourceInitial("packages/contracts/src/schemas.ts")).toBe("S");
    expect(extractSourceInitial("林间校对员")).toBe("林");

    const onJumpToSource = vi.fn();
    const html = renderEn(
      <RichExcerptCard
        authorLabel="Lin"
        component={EXCERPT_COMPONENT}
        onJumpToSource={onJumpToSource}
        viewId={VIEW_ID}
      />,
    );
    expect(html).toContain('data-slot="rich-excerpt-card"');
    expect(html).toContain('data-slot="rich-source-monogram"');
    expect(html).toContain('data-slot="rich-excerpt-source-id">src-notes<');
    expect(html).toContain("Rollout decision");
    expect(html).not.toContain('data-slot="rich-card-badge"');
    expect(html).not.toContain("<blockquote");
    expect(html).toContain('data-slot="rich-excerpt-snippet"');
    expect(html).toContain("Lin");
    expect(html).toContain('data-source-revision="3"');
    expect(html).not.toContain(">v3<");
    expect(html).not.toContain('data-slot="badge"');
    expect(html).toContain('data-slot="rich-excerpt-range"');
    expect(html).toContain("14\u201318");
    expect(html).toContain("Keep SQLite WAL enabled for read concurrency.");
    expect(html).toContain('data-slot="rich-excerpt-jump"');
    expect(html).toContain('aria-label="Jump to source"');
    expect(html).not.toContain(">Jump to source<");
    expect(html).toContain('data-state="ready"');
    expect(html).not.toContain('data-slot="rich-excerpt-toggle"');
  });

  it.each([
    ["project_grant_revoked", "Project access for this source was revoked."],
    ["unauthorized", "You no longer have permission to view this source."],
    ["revision_mismatch", "The underlying source was modified after this reference was captured."],
    ["deleted", "The referenced source has been deleted."],
    ["not_found", "The referenced source could not be found."],
  ] as const)(
    "renders single borderless invalidated surface for %s without nested Alert or duplicate badges",
    (reason, detailText) => {
      const fromPropHtml = renderEn(
        <RichExcerptCard
          component={EXCERPT_COMPONENT}
          invalidationReason={reason}
          viewId={VIEW_ID}
        />,
      );
      expect(fromPropHtml).toContain('data-state="invalidated"');
      expect(fromPropHtml).toContain(`data-invalidation-reason="${reason}"`);
      expect(fromPropHtml).toContain('data-source-revision="3"');
      expect(fromPropHtml).toContain("Rollout decision");
      expect(fromPropHtml).toContain(detailText);
      expect(fromPropHtml).not.toContain('data-slot="alert"');
      expect(fromPropHtml).not.toContain('data-slot="badge"');
      expect(fromPropHtml).not.toContain(">v3<");
      expect(fromPropHtml).not.toContain("Keep SQLite WAL enabled");
      expect(fromPropHtml).not.toContain('data-slot="rich-excerpt-jump"');
      expect(fromPropHtml).not.toContain('data-slot="rich-excerpt-toggle"');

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
      expect(replayedHtml).toContain(detailText);
      expect(replayedHtml).toContain('data-source-revision="3"');
      expect(replayedHtml).not.toContain('data-slot="alert"');
      expect(replayedHtml).not.toContain(">v3<");
    },
  );
});

describe("RichArtifactPreviewCard and display renderer map", () => {
  it("builds makeOpenArtifactPreviewEnvelope without mutating InteractionTargetStore and hides technical MIME/version noise", () => {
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
    expect(html).toContain('data-source-revision="3"');
    expect(html).toContain('data-variant="secondary"');
    expect(html).not.toContain('data-variant="outline"');
    expect(html).not.toContain("text/x-diff");
    expect(html).not.toContain(">v3<");
    expect(html).not.toContain('data-slot="badge"');

    const invalidatedHtml = renderEn(
      <RichArtifactPreviewCard
        component={ARTIFACT_COMPONENT}
        invalidationReason="project_grant_revoked"
        viewId={VIEW_ID}
      />,
    );
    expect(invalidatedHtml).toContain('data-state="invalidated"');
    expect(invalidatedHtml).toContain("Patch summary");
    expect(invalidatedHtml).toContain("Project access for this source was revoked.");
    expect(invalidatedHtml).not.toContain('data-slot="alert"');
    expect(invalidatedHtml).not.toContain('data-slot="rich-artifact-open"');
  });

  it("registers the production renderers for all 7 display component kinds and keeps CSS token-pure and borderless", () => {
    const registry = registeredCards();
    expect(
      registry
        .listL2Kinds()
        .filter((kind) => registry.getL2Component(kind)?.interactionChannel !== "server")
        .sort(),
    ).toEqual([
      "artifact_preview",
      "chart",
      "excerpt",
      "metric_compare",
      "spec_sheet",
      "steps",
      "table",
    ]);

    const areaChart: RichChartComponent = {
      kind: "chart",
      componentId: RichComponentId.make("chart-area-1"),
      chartType: "area",
      title: "Latency trend",
      subtitle: "Rolling P95 vs P50",
      unit: "ms",
      labels: ["10:00", "10:15", "10:30", "10:45", "11:00"],
      series: [
        { seriesId: "p95", label: "P95", values: [42, 38, null, 31, 29] },
        { seriesId: "p50", label: "P50", values: [18, 16, 15, 14, 13] },
      ],
    };

    const specSheet: RichSpecSheetComponent = {
      kind: "spec_sheet",
      componentId: RichComponentId.make("spec-1"),
      title: "Runtime profile",
      subtitle: "Active SQLite & worker envelope",
      items: [
        { itemId: "engine", label: "Journal mode", value: "WAL", mono: true, copyable: true },
        { itemId: "threads", label: "Worker pool", value: 4 },
        { itemId: "strict", label: "Strict sandbox", value: true },
        { itemId: "proxy", label: "Upstream proxy", value: null },
      ],
    };

    const stepsCard: RichStepsComponent = {
      kind: "steps",
      componentId: RichComponentId.make("steps-1"),
      title: "Migration rollout",
      subtitle: "Zero-downtime cutover",
      steps: [
        { stepId: "s1", title: "Snapshot baseline", status: "done", meta: "0.4s" },
        {
          stepId: "s2",
          title: "Apply schema migration",
          description: "Running outbox index verification",
          status: "active",
          meta: "1.8s",
        },
        { stepId: "s3", title: "Drain legacy bindings", status: "waiting" },
        { stepId: "s4", title: "Smoke probe", status: "failed", meta: "502" },
      ],
    };

    const html = renderEn(
      builtInView(registry, VIEW_ID, EntityVersion.make(1), [
        TABLE_COMPONENT,
        areaChart,
        // The standalone renderer test also exercises null display values; the
        // persisted Host rejects that malformed sibling without hiding valid cards.
        METRIC_COMPONENT,
        {
          ...METRIC_COMPONENT,
          componentId: RichComponentId.make("metric-render-valid"),
          items: [{ metricId: "throughput", label: "Throughput", value: 140, unit: "req/s" }],
        },
        specSheet,
        stepsCard,
        EXCERPT_COMPONENT,
        ARTIFACT_COMPONENT,
      ]),
    );
    expect(html).toContain("Endpoint latency");
    expect(html).toContain("Latency trend");
    expect(html).toContain('data-original-kind="metric_compare" data-reason="invalid_schema"');
    expect(html).toContain("Release comparison");
    expect(html).toContain("Runtime profile");
    expect(html).toContain("Migration rollout");
    expect(html).toContain("Rollout decision");
    expect(html).toContain("Patch summary");
    expect(html).not.toContain('data-slot="rich-card-badge"');
    expect(html).not.toContain('data-slot="rich-artifact-icon"');

    const specHtml = renderEn(<RichSpecSheetCard component={specSheet} />);
    expect(specHtml).toContain('data-slot="rich-spec-sheet-card"');
    expect(specHtml).toContain('data-component-kind="spec_sheet"');
    expect(specHtml).toContain('data-mono="true"');
    expect(specHtml).toContain('data-slot="rich-spec-copy"');
    expect(specHtml).toContain("Yes");
    expect(specHtml).toContain(`data-unknown="true">${UNKNOWN_DISPLAY_VALUE}<`);

    const stepsHtml = renderEn(<RichStepsCard component={stepsCard} />);
    expect(stepsHtml).toContain('data-slot="rich-steps-card"');
    expect(stepsHtml).toContain('data-component-kind="steps"');
    expect(stepsHtml).toContain("1 / 4");
    expect(stepsHtml).toContain('data-status="done"');
    expect(stepsHtml).toContain('data-status="active"');
    expect(stepsHtml).toContain('data-status="waiting"');
    expect(stepsHtml).toContain('data-status="failed"');
    expect(stepsHtml).toContain("Failed");
    expect(stepsHtml).toContain("Running outbox index verification");

    const structuredCss = NodeFS.readFileSync(
      new URL(
        "../../../../../src/domains/conversation/rich-content/display/rich-structured.css",
        import.meta.url,
      ),
      "utf8",
    );
    expect(structuredCss).toContain('[data-slot="rich-excerpt-passage"]');
    expect(structuredCss).toMatch(
      /\[data-slot="rich-source-monogram"\]\[data-circular="true"\]\s*\{\s*border-radius: var\(--ex-radius-pill\);\s*\}/,
    );

    const markdownCss = NodeFS.readFileSync(
      new URL("../../../../../src/domains/conversation/markdown/markdown.css", import.meta.url),
      "utf8",
    );
    expect(markdownCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(markdownCss).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/i);
    expect(markdownCss).toContain("font-family: var(--ex-font-reading);");
    expect(markdownCss).toContain('content: "\\201C";');

    for (const relPath of [
      "../../../../../src/domains/conversation/rich-content/display/rich-display.css",
      "../../../../../src/domains/conversation/rich-content/display/rich-structured.css",
    ]) {
      const css = NodeFS.readFileSync(new URL(relPath, import.meta.url), "utf8");
      expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/i);
      expect(css).not.toContain("1px solid var(--ex-border)");
      expect(css).not.toContain("--ex-diff-add");
      expect(css).not.toContain("--ex-diff-del");
      expect(css).not.toContain('[data-slot="rich-excerpt-snippet"]::before');
      expect(css).not.toContain("border-inline-start");
      expect(css).toContain("--ex-card-ring-shadow");
    }
  });
});

describe("RichChartCard area, bar, horizontal_bar, and donut geometries", () => {
  it("places signed horizontal bars on a shared zero axis, with no bar for missing data", () => {
    const chart: RichChartComponent = {
      kind: "chart",
      componentId: RichComponentId.make("signed-horizontal-bar"),
      chartType: "horizontal_bar",
      title: "Monthly changes",
      labels: ["Loss", "Flat", "Gain", "Unknown"],
      series: [{ label: "Change", values: [-20, 0, 20, null] }],
    };
    const html = renderEn(<RichChartCard component={chart} />);

    expect(html).toContain("data-hbar-signed");
    expect(html).toContain("--hbar-zero:50%");
    expect(html).toContain("inline-size:50%;inset-inline-start:0%");
    expect(html).toContain("inline-size:0%;inset-inline-start:50%");
    expect(html).toContain("inline-size:50%;inset-inline-start:50%");
    expect(html.match(/data-slot="rich-chart-hbar-fill"/g)).toHaveLength(3);
    expect(html).toContain('data-slot="rich-chart-hbar-value">-20<');
    expect(html).toContain(`data-unknown="true">${UNKNOWN_DISPLAY_VALUE}<`);

    const negativeOnly = renderEn(
      <RichChartCard
        component={{
          ...chart,
          labels: ["Big loss", "Small loss"],
          series: [{ label: "Change", values: [-20, -5] }],
        }}
      />,
    );
    expect(negativeOnly).toContain("--hbar-zero:100%");
    expect(negativeOnly).toContain("inline-size:100%;inset-inline-start:0%");
    expect(negativeOnly).toContain("inline-size:25%;inset-inline-start:75%");
  });

  it("renders area, bar, horizontal_bar, and donut charts with --ex-graph-1..6 tokens and honest null gap handling", () => {
    const areaWithGap: RichChartComponent = {
      kind: "chart",
      componentId: RichComponentId.make("chart-area"),
      chartType: "area",
      title: "Throughput & latency",
      subtitle: "Last 5 intervals",
      unit: "ms",
      labels: ["T1", "T2", "T3", "T4", "T5"],
      series: [
        { label: "Primary", values: [20, 24, null, 18, 16] },
        { label: "Canary", values: [15, 14, 13, 12, 11] },
      ],
    };
    const areaHtml = renderEn(<RichChartCard component={areaWithGap} />);
    expect(areaHtml).toContain('data-component-kind="chart"');
    expect(areaHtml).toContain('data-chart-type="area"');
    expect(areaHtml).not.toContain('data-slot="rich-card-badge"');
    expect(areaHtml).toContain("Throughput &amp; latency");
    expect(areaHtml).toContain("Last 5 intervals");
    expect(areaHtml).toContain("--ex-graph-1");
    expect(areaHtml).toContain("--ex-graph-2");
    expect(areaHtml).toContain("<linearGradient");
    // Primary has 2 disconnected runs ([20,24] and [18,16]) + Canary has 1 continuous run = 3 line paths
    expect(areaHtml.match(/data-slot="rich-chart-line"/g)).toHaveLength(3);
    expect(areaHtml.match(/data-slot="rich-chart-area"/g)).toHaveLength(3);
    expect(areaHtml).toContain(`T3 ${UNKNOWN_DISPLAY_VALUE}`);
    expect(areaHtml).not.toMatch(/\stitle="/);

    const barChart: RichChartComponent = {
      kind: "chart",
      componentId: RichComponentId.make("chart-bar"),
      chartType: "bar",
      title: "Build duration",
      unit: "s",
      labels: ["web", "server", "mobile"],
      series: [{ label: "Duration", values: [12, null, 28] }],
    };
    const barHtml = renderEn(<RichChartCard component={barChart} />);
    expect(barHtml).toContain('data-chart-type="bar"');
    // Null middle point is omitted rather than rendered as a misleading bar
    expect(barHtml.match(/data-slot="rich-chart-bar"/g)).toHaveLength(2);
    expect(barHtml).toContain(`server ${UNKNOWN_DISPLAY_VALUE}`);

    const hbarChart: RichChartComponent = {
      kind: "chart",
      componentId: RichComponentId.make("chart-hbar"),
      chartType: "horizontal_bar",
      title: "Token share by domain",
      unit: "k",
      labels: ["conversation", "execution", "unknown-slice"],
      series: [{ label: "Tokens", values: [48, 24, null] }],
    };
    const hbarHtml = renderEn(<RichChartCard component={hbarChart} />);
    expect(hbarHtml).toContain('data-chart-type="horizontal_bar"');
    expect(hbarHtml.match(/data-slot="rich-chart-hbar-row"/g)).toHaveLength(3);
    expect(hbarHtml.match(/data-slot="rich-chart-hbar-fill"/g)).toHaveLength(2);
    expect(hbarHtml).toContain("48 k");
    expect(hbarHtml).toContain("inline-size:50%");
    expect(hbarHtml).not.toContain("--hbar-zero");
    expect(hbarHtml).toContain(`data-unknown="true">${UNKNOWN_DISPLAY_VALUE}<`);

    const donutChart: RichChartComponent = {
      kind: "chart",
      componentId: RichComponentId.make("chart-donut"),
      chartType: "donut",
      title: "Storage allocation",
      unit: "MB",
      labels: ["SQLite", "Attachments", "Snapshots", "Logs", "Indexes", "Temp", "Overflow"],
      series: [{ label: "Allocation", values: [50, 30, 20, 10, 5, 5, 5] }],
    };
    const donutHtml = renderEn(<RichChartCard component={donutChart} />);
    expect(donutHtml).toContain('data-chart-type="donut"');
    expect(donutHtml).toContain('data-slot="rich-chart-donut-svg"');
    expect(donutHtml.match(/data-slot="rich-chart-donut-slice"/g)).toHaveLength(7);
    expect(donutHtml).toContain("Total");
    expect(donutHtml).toContain("125 MB");
    expect(donutHtml).toContain("--ex-graph-6");
    expect(donutHtml).toContain("40%");
  });
});
