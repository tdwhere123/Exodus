import {
  RichComponentId,
  RichViewId,
  type RichUiNode,
  type RichViewActionReceipt,
  type RichViewRecord,
  type RichViewServerActionEnvelope,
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
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../../render";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import { RichContentHost } from "~/domains/conversation/rich-content/registry/RichContentHost";
import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import "~/index.css";

const T0 = "2026-11-30T10:00:00.000Z";
const CONV_ID = ConversationId.make("conv-interactive");

function makeRichView(
  viewId: string,
  state: RichViewRecord["state"],
  nodes: ReadonlyArray<RichUiNode>,
  overrides: Partial<RichViewRecord> = {},
): RichViewRecord {
  return {
    viewId: RichViewId.make(viewId),
    author: {
      kind: "bot",
      botId: BotId.make("bot-lin"),
      originBindingId: BindingId.make("bind-lin"),
    },
    conversationId: CONV_ID,
    roomId: null,
    workItemId: null,
    projectId: ProjectId.make("proj-interactive"),
    sourceVersion: EntityVersion.make(1),
    title: "Interactive Dashboard",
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
    ...overrides,
  };
}

describe("PrimitiveTreeRenderer browser interactions (0-RPC local state + @Submit + Save/Pin + L3 sandbox)", () => {
  it("executes tabs, table sort/filter, @Set, @Toggle, and @Reset completely locally with 0 server calls", async () => {
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const onServerAction = vi.fn();
    const view = makeRichView(
      "view-local-state",
      {
        tab: "tab-table",
        filterQ: "",
        mode: "normal",
        tags: ["core"],
      },
      [
        [
          "text",
          {
            id: RichComponentId.make("mode-readout"),
            label: "Active Mode",
            bind: "mode",
          },
        ],
        [
          "text",
          {
            id: RichComponentId.make("tags-readout"),
            label: "Tags",
            bind: "tags",
          },
        ],
        [
          "button",
          {
            id: RichComponentId.make("btn-set-turbo"),
            label: "Set Turbo",
            action: ["@Set", "mode", "turbo"],
          },
        ],
        [
          "button",
          {
            id: RichComponentId.make("btn-toggle-edge"),
            label: "Toggle Edge",
            action: ["@Toggle", "tags", "edge"],
          },
        ],
        [
          "button",
          {
            id: RichComponentId.make("btn-reset-all"),
            label: "Reset All",
            action: ["@Reset"],
          },
        ],
        [
          "tabs",
          {
            id: RichComponentId.make("main-tabs"),
            bind: "tab",
            items: [
              { id: "tab-table", label: "Latency Table" },
              { id: "tab-chart", label: "Chart Panel" },
            ],
          },
          [
            "table",
            {
              id: RichComponentId.make("lat-table"),
              columns: [
                { key: "name", label: "Service", sortable: true },
                { key: "p95", label: "P95", valueType: "number", sortable: true },
              ],
              rows: [
                { rowId: "r-api", cells: { name: "api-gateway", p95: 42 } },
                { rowId: "r-db", cells: { name: "sqlite-store", p95: 8 } },
              ],
              filterable: true,
              filterKey: "filterQ",
            },
          ],
          [
            "chart",
            {
              id: RichComponentId.make("bar-chart"),
              title: "Throughput",
              chartType: "horizontal_bar",
              labels: ["Read", "Delta"],
              series: [{ name: "Ops", values: [120, -35] }],
              unit: "ops/s",
            },
          ],
        ],
      ],
    );

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div data-exodus-shell="" data-exodus-theme="ember">
          <RichContentHost registry={registry} view={view} onServerAction={onServerAction} />
        </div>
      </GTProvider>,
    );

    await expect.element(screen.getByText("normal")).toBeVisible();
    await screen.getByRole("button", { name: "Set Turbo" }).click();
    await expect.element(screen.getByText("turbo")).toBeVisible();

    await screen.getByRole("button", { name: "Toggle Edge" }).click();
    await expect.element(screen.getByText("core, edge")).toBeVisible();

    const search = screen.getByRole("searchbox", { name: "Filter rows" });
    await search.fill("sqlite");
    await expect.element(screen.getByRole("cell", { name: "sqlite-store" })).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "api-gateway" })).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Reset All" }).click();
    await expect.element(screen.getByText("normal")).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "api-gateway" })).toBeVisible();

    await screen.getByRole("button", { name: "P95" }).click();
    await expect
      .poll(() => screen.container.querySelector("tbody tr")?.textContent)
      .toContain("sqlite-store");

    await screen.getByRole("tab", { name: "Chart Panel" }).click();
    await expect.element(screen.getByText("Throughput")).toBeVisible();
    await expect.element(screen.getByText("-35 ops/s")).toBeVisible();

    expect(onServerAction).not.toHaveBeenCalled();
  });

  it("dispatches Save/Pin/Reusable controls, @OpenArtifact, @JumpSource, and preserves L3 html_render sandbox", async () => {
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const onSaveView = vi.fn(() => true);
    const onReuseView = vi.fn();
    const onOpenArtifactPreview = vi.fn();
    const onJumpToSource = vi.fn();
    const onServerAction = vi.fn(async (env: RichViewServerActionEnvelope) => {
      const receipt: RichViewActionReceipt = {
        actionId: env.actionId,
        viewId: env.viewId,
        componentId: env.componentId,
        sourceVersion: env.sourceVersion,
        actionKind: env.actionKind,
        status: "committed",
        acceptedAt: T0 as RichViewActionReceipt["acceptedAt"],
        submittedValues: env.payload.values,
        continuation: null,
      };
      return { status: "committed" as const, receipt };
    });

    const artifactId = RichComponentId.make("art-diff");
    const excerptId = RichComponentId.make("exc-main");
    const l2View = makeRichView(
      "view-host-actions",
      { reason: "approved", flags: ["tests"] },
      [
        [
          "artifact",
          {
            id: artifactId,
            title: "Diff Bundle",
            sourceRef: { sourceId: SourceId.make("diff.patch"), revision: Revision.make(3) },
            previewMode: "diff",
          },
        ],
        [
          "excerpt",
          {
            id: excerptId,
            title: "richContentService.ts",
            sourceRef: {
              sourceId: SourceId.make("apps/server/src/content/rich/richContentService.ts"),
              revision: Revision.make(5),
            },
            author: { kind: "system" },
            snippet: "Always re-verify caller SourceAuthorization per target conversation.",
            range: { startLine: 40, endLine: 52 },
          },
        ],
        [
          "field",
          {
            id: RichComponentId.make("fld-reason"),
            name: "reason",
            label: "Approval Note",
            fieldType: "textarea",
            bind: "reason",
            required: true,
          },
        ],
        [
          "button",
          {
            id: RichComponentId.make("btn-open-art"),
            label: "Inspect Diff",
            action: ["@OpenArtifact", { targetId: artifactId, previewMode: "diff" }],
          },
        ],
        [
          "button",
          {
            id: RichComponentId.make("btn-jump-src"),
            label: "Open Citation",
            action: ["@JumpSource", { targetId: excerptId }],
          },
        ],
        [
          "button",
          {
            id: RichComponentId.make("btn-commit"),
            label: "Approve Rollout",
            variant: "primary",
            action: ["@Submit", { include: ["reason"] }],
          },
        ],
      ],
      { reusable: true },
    );

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div data-exodus-shell="" data-exodus-theme="ember">
          <RichContentHost
            registry={registry}
            conversationId={CONV_ID}
            blocks={[
              l2View,
              {
                kind: "html_render",
                viewId: "l3-chart",
                htmlRender: { attachmentId: "att-sandbox", title: "Sandbox Diagram", height: 200 },
                src: "https://exodus.local/assets/att-sandbox.html",
              },
            ]}
            onSaveView={onSaveView}
            onReuseView={onReuseView}
            onOpenArtifactPreview={onOpenArtifactPreview}
            onJumpToSource={onJumpToSource}
            onServerAction={onServerAction}
          />
        </div>
      </GTProvider>,
    );

    await screen.getByRole("button", { name: "Pin view" }).click();
    expect(onSaveView).toHaveBeenCalledWith({ viewId: l2View.viewId, pinned: true });

    await screen.getByRole("button", { name: "Save view" }).click();
    await screen.getByRole("textbox", { name: "Saved view name" }).fill("Rollout Gate");
    await screen.getByRole("button", { name: "Save", exact: true }).click();
    expect(onSaveView).toHaveBeenLastCalledWith({
      viewId: l2View.viewId,
      savedName: "Rollout Gate",
      reusable: true,
    });

    await screen.getByRole("button", { name: "Reuse in conversation" }).click();
    expect(onReuseView).toHaveBeenCalledExactlyOnceWith(l2View.viewId);

    await screen.getByRole("button", { name: "Inspect Diff" }).click();
    expect(onOpenArtifactPreview).toHaveBeenCalledWith(
      expect.objectContaining({
        viewId: l2View.viewId,
        componentId: artifactId,
        previewMode: "diff",
      }),
    );

    await screen.getByRole("button", { name: "Open Citation" }).click();
    expect(onJumpToSource).toHaveBeenCalledWith(
      expect.objectContaining({ viewId: l2View.viewId, componentId: excerptId }),
    );

    await screen.getByRole("button", { name: "Approve Rollout" }).click();
    await expect.element(screen.getByText("Submitted", { exact: true })).toBeVisible();
    expect(onServerAction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        viewId: l2View.viewId,
        actionKind: "submit",
        payload: { values: { reason: "approved" }, include: ["reason"] },
      }),
    );

    // L3 sandbox iframe must preserve allow-scripts without allow-same-origin
    const iframe = screen.container.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).toContain("allow-scripts");
    expect(iframe?.getAttribute("sandbox")).not.toContain("allow-same-origin");
  });

  it("operates Base UI select fields and single/multiple choice controls locally without native select", async () => {
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const view = makeRichView("view-select-choice", { env: "prod", plan: "starter", addons: [] }, [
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
        "text",
        {
          id: RichComponentId.make("env-readout"),
          label: "Selected Environment",
          bind: "env",
        },
      ],
      [
        "choice",
        {
          id: RichComponentId.make("chc-plan"),
          bind: "plan",
          label: "Plan",
          mode: "single",
          layout: "compare",
          options: [
            {
              optionId: "starter",
              label: "Starter",
              points: ["Local storage", "Single workspace"],
            },
            {
              optionId: "pro",
              label: "Pro",
              recommended: true,
              points: ["Fast replay", "Unlimited pins"],
            },
          ],
        },
      ],
    ]);

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div data-exodus-shell="" data-exodus-theme="ember">
          <RichContentHost registry={registry} view={view} />
        </div>
      </GTProvider>,
    );

    expect(screen.container.querySelector("select")).toBeNull();
    const trigger = screen.getByRole("combobox", { name: /^Environment/ });
    await expect.element(trigger).toHaveTextContent("Production");
    await trigger.click();
    await screen.getByRole("option", { name: "Staging" }).click();
    await expect.element(trigger).toHaveTextContent("Staging");
    await expect.element(screen.getByText("staging")).toBeVisible();

    const proOption = screen.getByRole("radio", { name: /Pro/ });
    await proOption.click();
    await expect.element(proOption).toHaveAttribute("aria-checked", "true");
    const pointsList = screen.container.querySelector('[data-slot="rich-choice-points"]')!;
    expect(getComputedStyle(pointsList).listStyleType).toBe("disc");
  });
});
