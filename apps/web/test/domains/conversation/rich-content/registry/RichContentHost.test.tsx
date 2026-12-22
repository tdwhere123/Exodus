// @effect-diagnostics nodeBuiltinImport:off - verifies rich-content stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import {
  INITIAL_RICH_CONTENT_LOCAL_UI_STATE,
  makeOpenArtifactEnvelope,
  makeResetStateEnvelope,
  makeSetStateEnvelope,
  makeSubmitActionEnvelope,
  makeToggleStateEnvelope,
  routeRichViewAction,
  selectActiveArtifactPreview,
  selectRichViewStateValues,
  upsertRichViewInLocalState,
  type RichAnyView,
} from "@exodus/client-runtime/content";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  type RichExcerptProps,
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

import { RichCitationsGroup } from "~/domains/conversation/rich-content/primitives/SourcePrimitives";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import {
  RichComponentBoundary,
  RichContentHost,
  type RichL1CardBlock,
} from "~/domains/conversation/rich-content/registry/RichContentHost";
import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";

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

function makeBaseView(
  nodes: RichAnyView["nodes"],
  state: RichAnyView["state"] = {},
): RichViewRecord {
  return {
    viewId: VIEW_ID,
    author: { kind: "bot", botId: BOT_ID, originBindingId: BINDING_ID },
    conversationId: CONV_ID,
    roomId: null,
    workItemId: null,
    projectId: null,
    sourceVersion: VERSION,
    title: "Latency Summary",
    state,
    nodes,
    referencedSources: [],
    status: "active",
    savedName: null,
    pinned: false,
    reusable: false,
    savedAt: null,
    createdAt: T0,
    updatedAt: T0,
    deletedAt: null,
  };
}

describe("RichContentHost", () => {
  it("isolates malformed or unsafe primitive tuples in-place while preserving sibling nodes and order", () => {
    const registry = createRichContentRegistry({ l3: null });
    registry.registerL2Component({ kind: "metric", interactionChannel: "readonly" });
    registry.registerL2Component({ kind: "table", interactionChannel: "local" });

    const mixedView = {
      ...makeBaseView([]),
      nodes: [
        [
          "metric",
          {
            id: RichComponentId.make("comp-first"),
            label: "First metric",
            value: 10,
          },
        ],
        [
          "table",
          {
            id: RichComponentId.make("comp-unsafe"),
            columns: [{ key: "name", label: "Name" }],
            rows: [{ rowId: "r1", cells: { name: "<script>alert(1)</script>" } }],
          },
        ],
        [
          "degraded",
          {
            id: RichComponentId.make("comp-degraded"),
            originalKind: "excerpt",
            reason: "unsupported_primitive",
          },
        ],
        [
          "table",
          {
            id: RichComponentId.make("comp-third"),
            columns: [{ key: "name", label: "Name" }],
            rows: [{ rowId: "r2", cells: { name: "Third row intact" } }],
          },
        ],
      ],
    } as unknown as RichAnyView;

    const html = render(<RichContentHost view={mixedView} registry={registry} />);

    const firstIndex = html.indexOf("First metric");
    const unsafeIndex = html.indexOf('data-component-id="comp-unsafe"');
    const degradedIndex = html.indexOf('data-component-id="comp-degraded"');
    const thirdIndex = html.indexOf("Third row intact");

    expect(firstIndex).toBeGreaterThan(-1);
    expect(unsafeIndex).toBeGreaterThan(firstIndex);
    expect(degradedIndex).toBeGreaterThan(unsafeIndex);
    expect(thirdIndex).toBeGreaterThan(degradedIndex);

    expect(html).toContain("Blocked component");
    expect(html).toContain("Component unavailable");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain(" title=");
  });

  it("keeps missing table and choice data as separate compact notices without blocking valid siblings", () => {
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const view = {
      ...makeBaseView([]),
      nodes: [
        ["table", { id: "missing-columns" }],
        ["choice", { id: "missing-options" }],
        [
          "table",
          {
            id: "good-table",
            columns: [{ key: "label", label: "Item" }],
            rows: [{ rowId: "r1", cells: { label: "Visible data" } }],
          },
        ],
        [
          "degraded",
          {
            id: "unsupported",
            originalKind: "legacy_widget",
            reason: "unsupported_primitive",
          },
        ],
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
    expect(html).not.toContain('data-slot="rich-fallback-meta">choice');
    expect(html).toContain("This component type is not supported in this workspace.");
  });

  it("isolates duplicate node ids without affecting the first valid node or later siblings", () => {
    const registry = createRichContentRegistry({ l3: null });
    registry.registerL2Component({ kind: "metric", interactionChannel: "readonly" });

    const view = makeBaseView([
      [
        "metric",
        {
          id: RichComponentId.make("dup-id"),
          label: "Original component",
          value: 1,
        },
      ],
      [
        "metric",
        {
          id: RichComponentId.make("dup-id"),
          label: "Duplicate shadow",
          value: 2,
        },
      ],
      [
        "metric",
        {
          id: RichComponentId.make("after-dup"),
          label: "Following sibling",
          value: 3,
        },
      ],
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

    const siblingHtml = render(
      <RichComponentBoundary componentId="good-comp" kind="metric" resetKeys={["v1"]}>
        <div>Sibling healthy</div>
      </RichComponentBoundary>,
    );
    expect(siblingHtml).toContain("Sibling healthy");
    expect(siblingHtml).not.toContain("Component unavailable");
  });

  it("routes local state actions without server calls and routes @Submit cleanly", () => {
    const tableId = RichComponentId.make("table-1");
    const buttonId = RichComponentId.make("submit-1");
    const view = makeBaseView(
      [
        [
          "table",
          {
            id: tableId,
            columns: [{ key: "name", label: "Name", sortable: true }],
            rows: [{ rowId: "r1", cells: { name: "Alpha" } }],
            sortKey: "sortCol",
            sortDirKey: "sortDir",
            filterKey: "q",
          },
        ],
        [
          "button",
          {
            id: buttonId,
            label: "Confirm",
            action: ["@Submit", { include: ["tags"] }],
          },
        ],
      ],
      { q: "", tags: ["initial"] },
    );

    let state = upsertRichViewInLocalState(INITIAL_RICH_CONTENT_LOCAL_UI_STATE, view);

    for (const env of [
      makeSetStateEnvelope({ viewId: VIEW_ID, componentId: tableId, key: "q", value: "alp" }),
      makeSetStateEnvelope({
        viewId: VIEW_ID,
        componentId: tableId,
        key: "sortCol",
        value: "name",
      }),
      makeToggleStateEnvelope({
        viewId: VIEW_ID,
        componentId: buttonId,
        key: "tags",
        item: "added",
      }),
      makeOpenArtifactEnvelope({
        viewId: VIEW_ID,
        componentId: tableId,
        sourceRef: { sourceId: SourceId.make("src-doc"), revision: Revision.make(1) },
        previewMode: "diff",
      }),
    ]) {
      const route = routeRichViewAction(state, env);
      expect(route.channel).toBe("local");
      if (route.channel === "local") state = route.nextState;
    }

    expect(selectRichViewStateValues(state, VIEW_ID)).toMatchObject({
      q: "alp",
      sortCol: "name",
      tags: ["initial", "added"],
    });
    expect(selectActiveArtifactPreview(state)?.previewMode).toBe("diff");

    const resetRoute = routeRichViewAction(
      state,
      makeResetStateEnvelope({ viewId: VIEW_ID, componentId: tableId, key: "q" }),
    );
    expect(resetRoute.channel).toBe("local");
    if (resetRoute.channel === "local") {
      expect(selectRichViewStateValues(resetRoute.nextState, VIEW_ID).q).toBe("");
    }

    const submitEnv = makeSubmitActionEnvelope({
      actionId: RichActionId.make("act-1"),
      viewId: VIEW_ID,
      sourceVersion: VERSION,
      componentId: buttonId,
      actionKind: "submit",
      values: { tags: ["initial", "added"] },
      include: ["tags"],
    });
    const serverRoute = routeRichViewAction(state, submitEnv);
    expect(serverRoute.channel).toBe("server");
    if (serverRoute.channel === "server") {
      expect(serverRoute.rpcEnvelope).toEqual(submitEnv);
    }
  });

  it("renders L1 cards, L3 html blocks, invalidated views, and disabled L1 resource fallbacks in order", () => {
    const registry = createRichContentRegistry();
    registry.registerL2Component({ kind: "metric", interactionChannel: "readonly" });
    registry.registerL1Card({
      kind: "approval",
      render: ({ card }) => <div data-testid="l1-approval">{String(card.title)}</div>,
    });
    registry.registerL1Card({
      kind: "automation_report",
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
    const disabledL1Block: RichL1CardBlock = {
      layer: "system",
      blockId: "l1-disabled",
      card: { kind: "automation_report" },
    };

    const replayedView: RichReplayedView = {
      ...makeBaseView([
        [
          "metric",
          {
            id: RichComponentId.make("active-metric"),
            label: "Throughput",
            value: 99,
          },
        ],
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
          disabledL1Block,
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
    expect(html).toContain("Throughput");
    expect(html).toContain("Restricted view");
    expect(html).toContain('data-slot="rich-view-invalidated"');
    expect(html).toContain('data-slot="rich-html-render-card"');
    expect(html).toContain('title="Architecture"');
  });

  it("groups 2+ consecutive valid excerpts into RichCitationsGroup while keeping single or non-consecutive excerpts standalone", () => {
    const registry = createRichContentRegistry({ l3: null });
    registry.registerL2Component({ kind: "excerpt", interactionChannel: "local" });
    registry.registerL2Component({ kind: "table", interactionChannel: "local" });

    const ex1: RichExcerptProps = {
      id: RichComponentId.make("ex-1"),
      title: "AGENTS.md",
      sourceRef: { sourceId: SourceId.make("AGENTS.md"), revision: Revision.make(1) },
      author: { kind: "system" },
      snippet: "Keep domain decisions pure.",
      range: { startLine: 10, endLine: 14 },
    };
    const ex2: RichExcerptProps = {
      id: RichComponentId.make("ex-2"),
      title: "primitives.ts",
      sourceRef: {
        sourceId: SourceId.make("packages/contracts/src/content/rich/primitives.ts"),
        revision: Revision.make(2),
      },
      author: { kind: "bot", botId: BOT_ID },
      snippet: "Strict struct annotations reject excess properties.",
    };
    const ex3: RichExcerptProps = {
      id: RichComponentId.make("ex-single"),
      title: "Standalone note",
      sourceRef: { sourceId: SourceId.make("notes.md"), revision: Revision.make(1) },
      author: { kind: "user" },
      snippet: "Single trailing excerpt stays ungrouped.",
    };

    const view = makeBaseView([
      ["excerpt", ex1],
      ["excerpt", ex2],
      [
        "table",
        {
          id: RichComponentId.make("tbl-mid"),
          columns: [{ key: "k", label: "K" }],
          rows: [],
        },
      ],
      ["excerpt", ex3],
    ]);

    const collapsedHtml = render(<RichContentHost registry={registry} view={view} />);
    expect(collapsedHtml).toContain('data-slot="rich-citations-group"');
    expect(collapsedHtml).toContain("2 sources");
    expect(collapsedHtml).toContain('data-component-id="tbl-mid"');
    expect(collapsedHtml).toContain("Standalone note");
    expect(collapsedHtml.match(/data-slot="rich-excerpt-card"/g)).toHaveLength(1);

    const expandedHtml = render(
      <RichCitationsGroup
        items={[
          { slotKey: "ex-1", rawId: "ex-1", component: ex1 },
          { slotKey: "ex-2", rawId: "ex-2", component: ex2 },
        ]}
        onJumpToSource={vi.fn()}
        viewId={VIEW_ID}
      />,
    );
    expect(expandedHtml).toContain('data-slot="rich-citations-trigger"');
    expect(expandedHtml).toContain("2 sources");
  });

  it("suppresses the duplicate view header title when the first visible root node is a matching title text block", () => {
    const registry = registerDefaultRichContent(createRichContentRegistry({ l3: null }));
    const view = makeBaseView([
      [
        "stack",
        { id: RichComponentId.make("root-s"), dir: "v" },
        [
          "text",
          {
            id: RichComponentId.make("lead-title"),
            variant: "title",
            text: "Latency Summary",
          },
        ],
        [
          "metric",
          {
            id: RichComponentId.make("m1"),
            label: "P50",
            value: 14,
          },
        ],
      ],
    ]);

    const html = render(<RichContentHost registry={registry} view={view} />);
    expect(html).not.toContain('data-slot="rich-content-view-title"');
    expect(html).toContain('aria-label="Latency Summary"');
    expect(html).toContain('data-variant="title"');
  });

  it("keeps rich-content.css strictly on --ex-* semantic tokens without hardcoded color literals, broken tokens, or wireframe borders", () => {
    const css = NodeFS.readFileSync(
      new URL(
        "../../../../../src/domains/conversation/rich-content/rich-content.css",
        import.meta.url,
      ),
      "utf8",
    );
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/i);
    expect(css).not.toContain("1px solid var(--ex-border)");
    expect(css).not.toContain("--ex-success");
    expect(css).not.toContain("--ex-text-heading-sm");
    expect(css).toContain("--ex-well-bg");
  });
});

it("passes source navigation through the production standalone excerpt renderer", () => {
  const registry = createRichContentRegistry({ l3: null });
  registerDefaultRichContent(registry);
  const view = makeBaseView([
    [
      "excerpt",
      {
        id: RichComponentId.make("standalone-citation"),
        sourceRef: { sourceId: SourceId.make("opaque-source"), revision: Revision.make(1) },
        author: { kind: "user" },
        snippet: "Standalone linked message.",
      },
    ],
  ]);
  expect(
    render(<RichContentHost registry={registry} view={view} onJumpToSource={vi.fn()} />),
  ).toContain('aria-label="Jump to source"');
  expect(render(<RichContentHost registry={registry} view={view} />)).not.toContain(
    'aria-label="Jump to source"',
  );
});
