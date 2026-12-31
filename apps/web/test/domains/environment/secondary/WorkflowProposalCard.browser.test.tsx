import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { AutomationDraftDetails } from "@exodus/contracts/automation";
import type { RichReplayedView } from "@exodus/contracts/content";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { WorkflowPlanProposalReview } from "@exodus/contracts/workflow";
import { compactDynamicToolOutput } from "@exodus/shared/toolOutput";
import { GTProvider, initializeGT } from "gt-react";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { renderTimelineRichContent } from "~/domains/conversation/rich-content/timelineRichContent";
import { serverEnvironment } from "~/environments/server";
import { render } from "../../../render";
import "~/index.css";

const host = vi.hoisted(() => ({
  connected: true,
  permitted: true,
  query: vi.fn(),
  refresh: vi.fn(),
  confirmPlan: vi.fn(),
  rejectPlan: vi.fn(),
  confirmDraft: vi.fn(),
  rejectDraft: vi.fn(),
}));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  useEnvironment: () => ({ connection: { phase: host.connected ? "connected" : "disconnected" } }),
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => host.permitted,
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({ status: "ready", state: emptyDomainProjectionState }),
  useExodusDispatchCommand: () => vi.fn(),
}));
vi.mock("~/rpc/environmentQuery", async (original) => ({
  ...(await original<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: host.query,
}));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: unknown) => {
    if (command === serverEnvironment.confirmWorkflowPlan) return host.confirmPlan;
    if (command === serverEnvironment.rejectWorkflowPlan) return host.rejectPlan;
    if (command === serverEnvironment.confirmAutomationDraft) return host.confirmDraft;
    if (command === serverEnvironment.rejectAutomationDraft) return host.rejectDraft;
    throw new Error("Unexpected command");
  },
}));
initializeGT({ defaultLocale: "en", locales: ["en"] });
const environmentId = "local" as Parameters<typeof renderTimelineRichContent>[0]["environmentId"];
const iso = "2026-11-25T03:00:00.000Z";
const workflowRef = { viewId: "wf-view", sourceVersion: 1, proposalDigest: "a".repeat(64) };
const automationRef = { viewId: "auto-view", sourceVersion: 1, proposalDigest: "b".repeat(64) };
const plan = {
  ref: workflowRef,
  plan: {
    name: "DailyReport",
    version: 1,
    botId: null,
    nodes: [
      { id: "input", kind: "read", parameter: "summary", inputs: [] },
      {
        id: "result",
        kind: "output",
        parameter: "Report",
        inputs: [{ from: "input", when: "always" }],
      },
    ],
  },
  base: null,
  planDigest: "c".repeat(64),
  decision: "pending",
  registered: false,
} as unknown as WorkflowPlanProposalReview;
const automation = {
  ref: automationRef,
  draft: {
    title: "Daily digest",
    trigger: { kind: "schedule", schedule: { type: "fixed_time", timeOfDay: "09:30" } },
    execution: { kind: "workflow", proposal: workflowRef, input: { summary: "example" } },
  },
  botId: "mira",
  projectId: null,
  toolIds: [],
  maxRunsPerHour: 1,
  decision: null,
  ruleStatus: null,
} as unknown as AutomationDraftDetails;
const planQuery = { type: "plan" },
  automationQuery = { type: "automation" };
Object.assign(serverEnvironment, {
  workflowPlanProposal: () => planQuery,
  automationDraft: () => automationQuery,
});
function success(data: unknown) {
  return { data, isSuccess: true, isPending: false, error: null, refresh: host.refresh };
}
function content(kind: "workflow" | "automation") {
  const ref = kind === "workflow" ? workflowRef : automationRef;
  const marker = kind === "workflow" ? "workflowPlanProposal" : "automationProposal";
  const view = {
    ...ref,
    author: { kind: "bot", originBindingId: "binding", botId: "mira" },
    title: "Untrusted carrier label",
    conversationId: "conversation",
    projectId: null,
    roomId: null,
    workItemId: null,
    state: { [marker + "RequestId"]: "receipt", [marker + "Digest"]: ref.proposalDigest },
    nodes: [],
    referencedSources: [],
    status: "active",
    savedName: null,
    pinned: false,
    reusable: false,
    savedAt: null,
    createdAt: iso,
    updatedAt: iso,
    deletedAt: null,
  } as unknown as RichReplayedView;
  const toolName =
    kind === "workflow"
      ? "mcp__exodus__exodus_workflow_propose"
      : "mcp__exodus__exodus_automation_propose";
  const output = compactDynamicToolOutput({ ref, status: "pending" }, { toolName });
  const row = { item: { type: "dynamic_tool", toolName, output } } as unknown as TimelineWindowItem;
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {renderTimelineRichContent({
        row,
        environmentId,
        persistedViewsById: new Map([[view.viewId, view]]),
      })}
    </GTProvider>
  );
}
function resetHost() {
  vi.clearAllMocks();
  host.connected = true;
  host.permitted = true;
  host.query.mockImplementation((atom) => success(atom === planQuery ? plan : automation));
  host.confirmPlan.mockResolvedValue(AsyncResult.success({ registered: true }));
  host.confirmDraft.mockResolvedValue(AsyncResult.success({ status: "active" }));
}
it("renders an authoritative plan from a compacted tool result and waits for the human click", async () => {
  resetHost();
  await using screen = await render(content("workflow"));
  await expect.element(screen.getByText("DailyReport", { exact: true })).toBeVisible();
  expect(host.confirmPlan).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Create workflow" }).click();
  expect(host.confirmPlan).toHaveBeenCalledExactlyOnceWith({ environmentId, input: workflowRef });
  await expect.poll(() => host.refresh.mock.calls.length).toBe(1);
  expect(host.confirmDraft).not.toHaveBeenCalled();
});
it("does not offer approval when canonical receipt lookup fails", async () => {
  resetHost();
  host.query.mockReturnValue({
    data: null,
    isSuccess: false,
    isPending: false,
    error: "Proposal no longer available",
    refresh: host.refresh,
  });
  await using screen = await render(content("workflow"));
  await expect
    .element(screen.getByText("Proposal no longer available", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Create workflow" }))
    .not.toBeInTheDocument();
  expect(host.confirmPlan).not.toHaveBeenCalled();
});
it("shows the trigger and plan and issues only one combined automation approval", async () => {
  resetHost();
  await using screen = await render(content("automation"));
  await expect.element(screen.getByText("Daily digest", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Daily 09:30")).toBeVisible();
  await expect.element(screen.getByText("DailyReport", { exact: true })).toBeVisible();
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await page.viewport(720, 920);
    screen.container.style.margin = "24px auto";
    screen.container.style.maxWidth = "580px";
    await document.fonts.ready;
    await page.screenshot({
      path: ".workbench-previews/automation-proposal-card.png",
      animations: "disabled",
    });
  }

  await expect
    .element(screen.getByRole("button", { name: "Create workflow" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Activate automation" }).click();
  expect(host.confirmDraft).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: automationRef,
  });
  expect(host.confirmPlan).not.toHaveBeenCalled();
});

it("folds only authoritative completed receipts and keeps accepted but unfinished registration open", async () => {
  resetHost();
  host.query.mockImplementation((atom) =>
    success(atom === planQuery ? { ...plan, decision: "approved", registered: false } : automation),
  );
  {
    await using pending = await render(content("workflow"));
    await expect.element(pending.getByRole("button", { name: "Retry registration" })).toBeVisible();
    expect(pending.container.querySelector('[data-slot="workflow-proposal-receipt"]')).toBeNull();
  }
  host.query.mockImplementation((atom) =>
    success(atom === planQuery ? { ...plan, decision: "approved", registered: true } : automation),
  );
  await using screen = await render(content("workflow"));
  const receipt = screen.getByRole("button", { name: /DailyReport/ });
  await expect.element(screen.getByText("Workflow created", { exact: true })).toBeVisible();
  await expect.element(receipt).toHaveAttribute("aria-expanded", "false");
  await expect
    .poll(() => screen.container.querySelector('[data-slot="workflow-graph"]'))
    .toBeNull();
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await page.viewport(720, 500);
    screen.container.style.margin = "24px auto";
    screen.container.style.maxWidth = "580px";
    await page.screenshot({
      path: ".workbench-previews/workflow-completed-receipt.png",
      animations: "disabled",
    });
  }
  await receipt.click();
  await expect.element(receipt).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(() => screen.container.querySelector('[data-slot="workflow-graph"]'))
    .not.toBeNull();
  expect(host.confirmPlan).not.toHaveBeenCalled();
});
