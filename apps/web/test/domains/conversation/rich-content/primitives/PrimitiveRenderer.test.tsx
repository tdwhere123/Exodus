import {
  RichComponentId,
  RichViewId,
  type RichUiNode,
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

import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import { RichContentHost } from "~/domains/conversation/rich-content/registry/RichContentHost";
import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

const T0 = "2026-11-30T10:00:00.000Z";
const VIEW_ID = RichViewId.make("view-primitives");
const CONV_ID = ConversationId.make("conv-primitives");
const PROJECT_ID = ProjectId.make("proj-primitives");

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

function makeView(
  nodes: ReadonlyArray<RichUiNode>,
  overrides: Partial<RichViewRecord> = {},
): RichViewRecord {
  return {
    viewId: VIEW_ID,
    author: {
      kind: "bot",
      botId: BotId.make("bot-lin"),
      originBindingId: BindingId.make("bind-lin"),
    },
    conversationId: CONV_ID,
    roomId: null,
    workItemId: null,
    projectId: PROJECT_ID,
    sourceVersion: EntityVersion.make(1),
    title: "Release Overview",
    state: { activeTab: "overview", query: "", env: "prod", priority: "high" },
    nodes,
    referencedSources: [],
    status: "active",
    savedName: "Release Checklist",
    pinned: true,
    reusable: true,
    savedAt: T0 as RichViewRecord["savedAt"],
    createdAt: T0,
    updatedAt: T0,
    deletedAt: null,
    ...overrides,
  };
}

describe("PrimitiveTreeRenderer (16 composable --ex-* primitives)", () => {
  it("renders layout, display, source, chart, and interactive primitives together with Save/Pin badges", () => {
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const view = makeView([
      [
        "stack",
        { id: RichComponentId.make("root-stack"), dir: "v", gap: "sm" },
        [
          "card",
          {
            id: RichComponentId.make("summary-card"),
            title: "Spec Sheet",
            subtitle: "Cluster parameters",
          },
          [
            "grid",
            { id: RichComponentId.make("kpi-grid"), cols: 2, gap: "sm" },
            [
              "metric",
              {
                id: RichComponentId.make("m-p95"),
                label: "P95 Latency",
                value: 42,
                unit: "ms",
                delta: "-12%",
                trend: "down",
                ratio: 0.42,
              },
            ],
            [
              "metric",
              {
                id: RichComponentId.make("m-err"),
                label: "Unknown Metric",
                value: "unknown",
              },
            ],
          ],
          ["divider", { id: RichComponentId.make("div-1"), label: "Endpoints" }],
          [
            "text",
            {
              id: RichComponentId.make("txt-endpoint"),
              label: "Gateway URL",
              text: "https://gateway.local/v1",
              mono: true,
              copyable: true,
            },
          ],
          ["badge", { id: RichComponentId.make("bdg-ok"), label: "Healthy", tone: "success" }],
        ],
        [
          "tabs",
          {
            id: RichComponentId.make("view-tabs"),
            bind: "activeTab",
            items: [
              { id: "overview", label: "Overview" },
              { id: "details", label: "Details" },
            ],
          },
          [
            "steps",
            {
              id: RichComponentId.make("deploy-steps"),
              title: "Rollout Steps",
              steps: [
                { stepId: "s1", title: "Build container", status: "done", meta: "14s" },
                { stepId: "s2", title: "Run migrations", status: "active" },
              ],
            },
          ],
          ["text", { id: RichComponentId.make("tab-details-txt"), text: "Detailed trace output" }],
        ],
        [
          "chart",
          {
            id: RichComponentId.make("latency-chart"),
            title: "Latency Trend",
            chartType: "area",
            labels: ["T1", "T2", "T3"],
            series: [{ name: "P95", values: [24, null, 38] }],
            unit: "ms",
          },
        ],
        [
          "table",
          {
            id: RichComponentId.make("services-table"),
            title: "Services",
            columns: [
              { key: "service", label: "Service", sortable: true },
              { key: "latency", label: "Latency", valueType: "number", align: "right" },
            ],
            rows: [
              { rowId: "r1", cells: { service: "api", latency: 18 } },
              { rowId: "r2", cells: { service: "worker", latency: null } },
            ],
            filterable: true,
          },
        ],
        [
          "excerpt",
          {
            id: RichComponentId.make("cit-1"),
            title: "AGENTS.md",
            sourceRef: { sourceId: SourceId.make("AGENTS.md"), revision: Revision.make(1) },
            author: { kind: "system" },
            snippet: "One semantic authority per identity.",
            range: { startLine: 30, endLine: 34 },
          },
        ],
        [
          "excerpt",
          {
            id: RichComponentId.make("cit-2"),
            title: "product.md",
            sourceRef: {
              sourceId: SourceId.make(".do-it/specs/product.md"),
              revision: Revision.make(2),
            },
            author: { kind: "bot", botId: BotId.make("bot-lin") },
            snippet: "Local-first single-user personal environment.",
          },
        ],
        [
          "artifact",
          {
            id: RichComponentId.make("art-report"),
            title: "Benchmark Report",
            sourceRef: { sourceId: SourceId.make("bench.md"), revision: Revision.make(1) },
            previewMode: "file",
          },
        ],
        [
          "field",
          {
            id: RichComponentId.make("fld-env"),
            name: "env",
            label: "Environment",
            fieldType: "select",
            bind: "env",
            options: [
              { value: "prod", label: "Production" },
              { value: "staging", label: "Staging" },
            ],
          },
        ],
        [
          "choice",
          {
            id: RichComponentId.make("chc-prio"),
            bind: "priority",
            label: "Priority",
            mode: "single",
            layout: "compare",
            options: [
              { optionId: "high", label: "High", recommended: true },
              { optionId: "low", label: "Low" },
            ],
          },
        ],
        [
          "button",
          {
            id: RichComponentId.make("btn-apply"),
            label: "Apply",
            variant: "primary",
            action: ["@Submit", { include: ["env", "priority"] }],
          },
        ],
      ],
    ]);

    const html = render(
      <RichContentHost
        registry={registry}
        view={view}
        onSaveView={vi.fn()}
        onReuseView={vi.fn()}
        onJumpToSource={vi.fn()}
        onOpenArtifactPreview={vi.fn()}
        onServerAction={vi.fn()}
      />,
    );

    expect(html).toContain("Release Overview");
    expect(html).toContain("Release Checklist");
    expect(html).toContain("Pinned");
    expect(html).toContain("Reusable");
    expect(html).toContain("Reuse in conversation");
    expect(html).toContain("Spec Sheet");
    expect(html).toContain("42");
    expect(html).toContain('data-unknown="true"');
    expect(html).toContain("https://gateway.local/v1");
    expect(html).toContain('aria-label="Copy value"');
    expect(html).toContain("Healthy");
    expect(html).toContain("Build container");
    expect(html).toContain("Latency Trend");
    expect(html).toContain("var(--ex-graph-1)");
    expect(html).toContain("2 sources");
    expect(html).toContain("Benchmark Report");
    expect(html).toContain("Production");
    expect(html).toContain("Recommended");
    expect(html).toContain("Apply");
    expect(html).not.toMatch(/#[0-9a-fA-F]{6}/);
  });

  it.each(["line", "area", "bar", "horizontal_bar", "donut", "sparkline"] as const)(
    "renders %s chart mode cleanly with --ex-* tokens",
    (chartType) => {
      const registry = registerDefaultRichContent(createRichContentRegistry({ l3: null }));
      const html = render(
        <RichContentHost
          registry={registry}
          view={makeView([
            [
              "chart",
              {
                id: RichComponentId.make(`chart-${chartType}`),
                title: `Chart ${chartType}`,
                chartType,
                labels: ["Q1", "Q2", "Q3"],
                series: [{ name: "Score", values: [12, -4, 28] }],
                unit: "pts",
              },
            ],
          ])}
        />,
      );
      expect(html).toContain(`data-chart-type="${chartType}"`);
      expect(html).toContain("var(--ex-graph-1)");
    },
  );

  it("degrades deeply nested or malformed primitive nodes in-place without affecting valid siblings", () => {
    const registry = registerDefaultRichContent(createRichContentRegistry({ l3: null }));
    const deeplyInvalid = [
      "stack",
      { id: RichComponentId.make("s1") },
      [
        "text",
        {
          id: RichComponentId.make("bad-js"),
          text: "javascript:alert(1)",
        },
      ],
      [
        "metric",
        {
          id: RichComponentId.make("good-metric"),
          label: "Intact",
          value: "100%",
        },
      ],
    ] as unknown as RichUiNode;

    const html = render(<RichContentHost registry={registry} view={makeView([deeplyInvalid])} />);
    expect(html).toContain('data-reason="unsafe_content"');
    expect(html).toContain("Blocked component");
    expect(html).toContain("Intact");
    expect(html).toContain("100%");
    expect(html).not.toContain("javascript:alert");
  });
});
