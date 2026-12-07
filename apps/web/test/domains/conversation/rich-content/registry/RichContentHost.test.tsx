// @effect-diagnostics nodeBuiltinImport:off - verifies rich-content stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  makeCollapseComponentEnvelope,
  makeContinueWithSelectionEnvelope,
  makeFilterTableEnvelope,
  makeOpenArtifactPreviewEnvelope,
  makeSortTableEnvelope,
  makeZoomComponentEnvelope,
  type RichAnyView,
} from "@exodus/client-runtime/content";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  type RichReplayedView,
  type RichViewRecord,
} from "@exodus/contracts/content";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  RichCitationsGroup,
  RichExcerptCard,
} from "~/domains/conversation/rich-content/display/RichExcerptCard";
import {
  RichComponentBoundary,
  RichContentHost,
  type RichL1CardBlock,
} from "~/domains/conversation/rich-content/registry/RichContentHost";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import {
  createRichContentRegistry,
  type RichL2RendererContext,
} from "~/domains/conversation/rich-content/registry/richContentRegistry";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

const T0 = "2026-11-30T10:00:00.000Z";
const VIEW_ID = RichViewId.make("view-1");
const CONV_ID = ConversationId.make("conv-1");
const BOT_ID = BotId.make("bot-lin");
const BINDING_ID = BindingId.make("bind-1");
const VERSION = EntityVersion.make(1);

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

function makeBaseView(components: RichAnyView["components"]): RichViewRecord {
  return {
    viewId: VIEW_ID,
    author: { kind: "bot", botId: BOT_ID, originBindingId: BINDING_ID },
    conversationId: CONV_ID,
    roomId: null,
    workItemId: null,
    projectId: null,
    sourceVersion: VERSION,
    title: "Latency Summary",
    components,
    referencedSources: [],
    status: "active",
    createdAt: T0,
    updatedAt: T0,
    deletedAt: null,
  };
}

describe("RichContentHost", () => {
  it("isolates malformed or unsafe components in-place while preserving sibling components and order", () => {
    const registry = createRichContentRegistry({ l3: null });
    registry.registerL2Component({
      kind: "metric_compare",
      interactionChannel: "readonly",
      render: ({ component }) => (
        <div data-testid={`metric-${component.componentId}`}>{component.items[0]?.label}</div>
      ),
    });
    registry.registerL2Component({
      kind: "table",
      interactionChannel: "local",
      render: ({ component }) => (
        <div data-testid={`table-${component.componentId}`}>{component.rows[0]?.cells.name}</div>
      ),
    });

    const mixedView = {
      ...makeBaseView([]),
      components: [
        {
          kind: "metric_compare",
          componentId: RichComponentId.make("comp-first"),
          items: [{ label: "First metric", value: 10 }],
        },
        {
          kind: "table",
          componentId: RichComponentId.make("comp-unsafe"),
          columns: [{ key: "name", label: "Name" }],
          rows: [{ cells: { name: "<script>alert(1)</script>" } }],
        },
        {
          kind: "degraded",
          componentId: RichComponentId.make("comp-degraded"),
          originalKind: "excerpt",
          reason: "unsupported_kind",
        },
        {
          kind: "table",
          componentId: RichComponentId.make("comp-third"),
          columns: [{ key: "name", label: "Name" }],
          rows: [{ cells: { name: "Third row intact" } }],
        },
      ],
    } as unknown as RichAnyView;

    const html = render(<RichContentHost view={mixedView} registry={registry} />);

    const firstIndex = html.indexOf('data-testid="metric-comp-first"');
    const unsafeIndex = html.indexOf('data-component-id="comp-unsafe"');
    const degradedIndex = html.indexOf('data-component-id="comp-degraded"');
    const thirdIndex = html.indexOf('data-testid="table-comp-third"');

    expect(firstIndex).toBeGreaterThan(-1);
    expect(unsafeIndex).toBeGreaterThan(firstIndex);
    expect(degradedIndex).toBeGreaterThan(unsafeIndex);
    expect(thirdIndex).toBeGreaterThan(degradedIndex);

    expect(html).toContain("First metric");
    expect(html).toContain("Blocked component");
    expect(html).toContain("Component unavailable");
    expect(html).toContain("Third row intact");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain(" title=");
  });

  it("keeps missing table and comparison data as separate compact notices without blocking valid siblings", () => {
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const view = {
      ...makeBaseView([]),
      components: [
        { kind: "table", componentId: "missing-columns" },
        { kind: "option_compare", componentId: "missing-options" },
        {
          kind: "table",
          componentId: "good-table",
          columns: [{ key: "label", label: "Item" }],
          rows: [{ cells: { label: "Visible data" } }],
        },
        {
          kind: "degraded",
          componentId: "unsupported",
          originalKind: "excerpt",
          reason: "unsupported_kind",
        },
      ],
    } as unknown as RichAnyView;
    const html = render(<RichContentHost view={view} registry={registry} />);
    const tableNotice = html.indexOf('aria-label="Table unavailable"');
    const comparisonNotice = html.indexOf('aria-label="Comparison unavailable"');
    const validTable = html.indexOf("Visible data");

    expect(tableNotice).toBeGreaterThan(-1);
    expect(comparisonNotice).toBeGreaterThan(tableNotice);
    expect(validTable).toBeGreaterThan(comparisonNotice);
    expect(html.match(/data-compact=""/g)).toHaveLength(2);
    expect(html.match(/data-reason="invalid_schema"/g)).toHaveLength(2);
    expect(html).toContain("Ask the Bot to show it in plain text.");
    expect(html).not.toContain('data-slot="rich-fallback-meta">option_compare');
    expect(html).toContain("This component type is not supported in this workspace.");
  });

  it("isolates duplicate componentIds without affecting the first valid component or later siblings", () => {
    const registry = createRichContentRegistry({ l3: null });
    registry.registerL2Component({
      kind: "metric_compare",
      interactionChannel: "readonly",
      render: ({ component }) => <span>{component.items[0]?.label}</span>,
    });

    const view = makeBaseView([
      {
        kind: "metric_compare",
        componentId: RichComponentId.make("dup-id"),
        items: [{ label: "Original component", value: 1 }],
      },
      {
        kind: "metric_compare",
        componentId: RichComponentId.make("dup-id"),
        items: [{ label: "Duplicate shadow", value: 2 }],
      },
      {
        kind: "metric_compare",
        componentId: RichComponentId.make("after-dup"),
        items: [{ label: "Following sibling", value: 3 }],
      },
    ]);

    const html = render(<RichContentHost view={view} registry={registry} />);
    expect(html).toContain("Original component");
    expect(html).not.toContain("Duplicate shadow");
    expect(html).toContain('data-reason="duplicate_component_id"');
    expect(html).toContain("Following sibling");
  });

  it("isolates throwing renderers inside RichComponentBoundary and resets when resetKeys change", () => {
    const onError = vi.fn();
    const throwingBoundary = new RichComponentBoundary({
      componentId: "bad-comp",
      kind: "table",
      resetKeys: ["v1"],
      onError,
      children: <div>Normal output</div>,
    });

    expect(throwingBoundary.state.hasError).toBe(false);
    const nextErrorState = RichComponentBoundary.getDerivedStateFromError();
    throwingBoundary.state = { ...throwingBoundary.state, ...nextErrorState };
    throwingBoundary.componentDidCatch(new Error("boom"), { componentStack: "" });

    expect(onError).toHaveBeenCalledTimes(1);
    const fallbackHtml = render(throwingBoundary.render());
    expect(fallbackHtml).toContain('data-slot="rich-component-fallback"');
    expect(fallbackHtml).toContain('data-reason="runtime_error"');
    expect(fallbackHtml).toContain("Component unavailable");
    expect(fallbackHtml).not.toContain("Normal output");

    const resetPatch = RichComponentBoundary.getDerivedStateFromProps(
      {
        componentId: "bad-comp",
        kind: "table",
        resetKeys: ["v2"],
        children: <div>Recovered output</div>,
      },
      throwingBoundary.state,
    );
    expect(resetPatch).toEqual({ hasError: false, resetKeys: ["v2"] });

    // Sibling boundary remains completely unaffected.
    const siblingHtml = render(
      <RichComponentBoundary componentId="good-comp" kind="metric_compare" resetKeys={["v1"]}>
        <div>Sibling healthy</div>
      </RichComponentBoundary>,
    );
    expect(siblingHtml).toContain("Sibling healthy");
    expect(siblingHtml).not.toContain("Component unavailable");
  });

  it("routes local actions without invoking server dispatch and routes server actions cleanly", () => {
    const registry = createRichContentRegistry({ l3: null });
    const capturedContexts: Array<RichL2RendererContext> = [];

    registry.registerL2Component({
      kind: "table",
      interactionChannel: "local",
      render: ({ context }) => {
        capturedContexts.push(context);
        return (
          <div
            data-sort={context.localState.table?.sortColumnKey ?? "none"}
            data-collapsed={String(context.localState.collapsed)}
          />
        );
      },
    });

    const tableId = RichComponentId.make("table-1");
    const view = makeBaseView([
      {
        kind: "table",
        componentId: tableId,
        columns: [{ key: "name", label: "Name", sortable: true, filterable: true }],
        rows: [{ rowId: "r1", cells: { name: "Alpha" } }],
      },
    ]);

    const onServerAction = vi.fn();
    const onLocalStateChange = vi.fn();
    const onOpenArtifactPreview = vi.fn();

    render(
      <RichContentHost
        view={view}
        registry={registry}
        initialLocalState={INITIAL_RICH_CONTENT_LOCAL_UI_STATE}
        onLocalStateChange={onLocalStateChange}
        onOpenArtifactPreview={onOpenArtifactPreview}
        onServerAction={onServerAction}
      />,
    );

    expect(capturedContexts).toHaveLength(1);
    const dispatch = capturedContexts[0]!.dispatchAction;

    dispatch(
      makeSortTableEnvelope({
        viewId: VIEW_ID,
        componentId: tableId,
        columnKey: "name",
        direction: "asc",
      }),
    );
    dispatch(
      makeFilterTableEnvelope({
        viewId: VIEW_ID,
        componentId: tableId,
        query: "alp",
      }),
    );
    dispatch(
      makeCollapseComponentEnvelope({
        viewId: VIEW_ID,
        componentId: tableId,
        collapsed: true,
      }),
    );
    dispatch(
      makeZoomComponentEnvelope({
        viewId: VIEW_ID,
        componentId: tableId,
        zoomLevel: 1.5,
      }),
    );
    dispatch(
      makeOpenArtifactPreviewEnvelope({
        viewId: VIEW_ID,
        componentId: tableId,
        sourceRef: {
          sourceId: SourceId.make("src-doc"),
          revision: Revision.make(1),
        },
        previewMode: "diff",
      }),
    );

    expect(onServerAction).not.toHaveBeenCalled();
    expect(onLocalStateChange).toHaveBeenCalledTimes(5);
    expect(onOpenArtifactPreview).toHaveBeenCalledTimes(1);

    const serverEnvelope = makeContinueWithSelectionEnvelope({
      actionId: RichActionId.make("act-1"),
      viewId: VIEW_ID,
      sourceVersion: VERSION,
      componentId: tableId,
      selectedOptionIds: ["opt-a"],
    });
    dispatch(serverEnvelope);
    expect(onServerAction).toHaveBeenCalledTimes(1);
    expect(onServerAction).toHaveBeenCalledWith(serverEnvelope);
  });

  it("renders L1 cards, L3 html blocks, invalidated views, and GenericResourceCard fallbacks in order", () => {
    const registry = createRichContentRegistry();
    registry.registerL1Card({
      kind: "approval",
      render: ({ card }) => <div data-testid="l1-approval">{String(card.title)}</div>,
    });
    registry.registerL2Component({
      kind: "metric_compare",
      interactionChannel: "readonly",
      isEnabled: () => false,
      getFallbackResource: () => ({
        kind: "file",
        projectId: ProjectId.make("proj-2"),
        path: "metrics.csv",
      }),
      render: () => null,
    });

    const l1Block: RichL1CardBlock = {
      layer: "system",
      blockId: "l1-1",
      card: { kind: "approval", requestId: "req-9", title: "Confirm patch" },
    };

    const replayedView: RichReplayedView = {
      ...makeBaseView([
        {
          kind: "metric_compare",
          componentId: RichComponentId.make("disabled-metric"),
          items: [{ label: "Throughput", value: 99 }],
        },
      ]),
      viewId: RichViewId.make("view-replayed"),
    };

    const invalidatedView: RichReplayedView = {
      ...makeBaseView([]),
      viewId: RichViewId.make("view-invalid"),
      status: "invalidated",
      title: "Restricted view",
    };

    const html = render(
      <RichContentHost
        registry={registry}
        blocks={[
          l1Block,
          replayedView,
          invalidatedView,
          {
            kind: "html_render",
            viewId: "html-1",
            htmlRender: { attachmentId: "att-1", title: "Architecture", height: 220 },
            src: "https://exodus.local/assets/att-1.html",
          },
        ]}
      />,
    );

    expect(html).toContain("Confirm patch");
    expect(html).toContain('data-ex-resource-card=""');
    expect(html).toContain("metrics.csv");
    expect(html).toContain("Disabled");
    expect(html).toContain("Restricted view");
    expect(html).toContain('data-slot="rich-view-invalidated"');
    expect(html).toContain('data-slot="rich-html-render-card"');
    expect(html).toContain('title="Architecture"');
  });

  it("groups 2+ consecutive valid excerpts into RichCitationsGroup while keeping single or non-consecutive excerpts standalone", () => {
    const registry = createRichContentRegistry({ l3: null });
    registry.registerL2Component({
      kind: "excerpt",
      interactionChannel: "readonly",
      render: ({ component, context }) => (
        <RichExcerptCard component={component} viewId={context.view.viewId} />
      ),
    });
    registry.registerL2Component({
      kind: "table",
      interactionChannel: "local",
      render: ({ component }) => <div data-testid={`tbl-${component.componentId}`}>Table</div>,
    });

    const ex1 = {
      kind: "excerpt" as const,
      componentId: RichComponentId.make("ex-1"),
      title: "AGENTS.md",
      sourceRef: { sourceId: SourceId.make("AGENTS.md"), revision: Revision.make(1) },
      author: { kind: "system" as const },
      snippet: "Keep domain decisions pure.",
      range: { startLine: 10, endLine: 14 },
    };
    const ex2 = {
      kind: "excerpt" as const,
      componentId: RichComponentId.make("ex-2"),
      title: "schemas.ts",
      sourceRef: {
        sourceId: SourceId.make("packages/contracts/src/schemas.ts"),
        revision: Revision.make(2),
      },
      author: { kind: "bot" as const, botId: BOT_ID },
      snippet: "Strict struct annotations reject excess properties.",
    };
    const ex3 = {
      kind: "excerpt" as const,
      componentId: RichComponentId.make("ex-single"),
      title: "Standalone note",
      sourceRef: { sourceId: SourceId.make("notes.md"), revision: Revision.make(1) },
      author: { kind: "user" as const },
      snippet: "Single trailing excerpt stays ungrouped.",
    };

    const view = makeBaseView([
      ex1,
      ex2,
      {
        kind: "table",
        componentId: RichComponentId.make("tbl-mid"),
        columns: [{ key: "k", label: "K" }],
        rows: [],
      },
      ex3,
    ]);

    const collapsedHtml = render(<RichContentHost registry={registry} view={view} />);
    expect(collapsedHtml).toContain('data-slot="rich-citations-group"');
    expect(collapsedHtml).toContain('data-count="2"');
    expect(collapsedHtml).toContain("2 sources");
    expect(collapsedHtml.match(/data-circular="true"/g)).toHaveLength(2);
    expect(collapsedHtml).toContain('data-testid="tbl-tbl-mid"');
    expect(collapsedHtml.match(/data-slot="rich-excerpt-card"/g)).toHaveLength(1);
    expect(collapsedHtml).toContain("Standalone note");

    const expandedHtml = render(
      <RichCitationsGroup
        defaultExpanded
        items={[
          { boundaryId: "ex-1", rawComponentId: "ex-1", component: ex1 },
          { boundaryId: "ex-2", rawComponentId: "ex-2", component: ex2 },
        ]}
        onJumpToSource={vi.fn()}
        sourceVersion={1}
        viewId={VIEW_ID}
      />,
    );
    expect(expandedHtml).toContain('data-slot="rich-citations-list"');
    expect(expandedHtml.match(/data-slot="rich-content-item"/g)).toHaveLength(2);
    expect(expandedHtml).toContain("AGENTS.md");
    expect(expandedHtml).toContain("schemas.ts");
    expect(expandedHtml).toContain("10\u201314");
  });

  it("keeps rich-content.css strictly on --ex-* semantic tokens without hardcoded color literals or wireframe borders", () => {
    const css = NodeFS.readFileSync(
      new URL(
        "../../../../../src/domains/conversation/rich-content/registry/rich-content.css",
        import.meta.url,
      ),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/i);
    expect(css).not.toContain("1px solid var(--ex-border)");
    expect(css).toContain("--ex-well-bg");
  });
});

it("passes source navigation through the production standalone excerpt renderer", () => {
  const registry = createRichContentRegistry({ l3: null });
  registerDefaultRichContent(registry);
  const view = makeBaseView([
    {
      kind: "excerpt",
      componentId: RichComponentId.make("standalone-citation"),
      sourceRef: { sourceId: SourceId.make("opaque-source"), revision: Revision.make(1) },
      author: { kind: "user" },
      snippet: "Standalone linked message.",
    },
  ]);
  expect(
    render(<RichContentHost registry={registry} view={view} onJumpToSource={vi.fn()} />),
  ).toContain('aria-label="Jump to source"');
  expect(render(<RichContentHost registry={registry} view={view} />)).not.toContain(
    'aria-label="Jump to source"',
  );
});
