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
import "~/shell/workspaceAppearance.css";
import { applyPalettePreferences, getAppearanceRuntimeSnapshot } from "~/appearance/themeRuntime";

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
vi.mock("~/environments/entities", async (original) => ({
  ...(await original<typeof import("~/environments/entities")>()),
  useProjects: () => [{ environmentId: "local", id: "project:research", title: "Research folder" }],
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
} as unknown as Extract<AutomationDraftDetails, { draft: unknown }>;
const remoteTarget = { environmentId: "paired-own-host", remoteProjectId: "project:research" };
const remotePlan = {
  ...plan,
  plan: {
    name: "DailyReport",
    version: 1,
    botId: "mira",
    projectId: null,
    remoteReadTarget: remoteTarget,
    nodes: [
      { id: "worker", kind: "worker", parameter: "Summarize the project documents", inputs: [] },
      {
        id: "result",
        kind: "output",
        parameter: "Summary",
        inputs: [{ from: "worker", when: "always" }],
      },
    ],
  },
} as unknown as WorkflowPlanProposalReview;
const remoteDraft = {
  ...automation,
  toolIds: ["read", "grep", "find", "ls"],
  draft: {
    ...automation.draft,
    execution: {
      kind: "workflow",
      proposal: workflowRef,
      remoteRead: { target: remoteTarget, maxCostUnitsPerHour: 2.5 },
    },
  },
} as unknown as Extract<AutomationDraftDetails, { draft: unknown }>;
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
it("registers an exact paired read-only plan only on explicit human action without starting a run", async () => {
  resetHost();
  host.query.mockReturnValue(success(remotePlan));
  await using screen = await render(content("workflow"));
  await expect.element(screen.getByText(remoteTarget.environmentId, { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText(remoteTarget.remoteProjectId, { exact: true }))
    .toBeVisible();
  await screen.getByText("Reviewed plan identity", { exact: true }).click();
  await expect.element(screen.getByText(remotePlan.planDigest, { exact: true })).toBeVisible();
  expect(host.confirmPlan).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Register read-only plan" }).click();
  expect(host.confirmPlan).toHaveBeenCalledExactlyOnceWith({ environmentId, input: workflowRef });
  expect(host.confirmDraft).not.toHaveBeenCalled();
  await expect.poll(() => host.refresh.mock.calls.length).toBe(1);
});
it("does not register a rejected, unavailable, stale or pending paired plan", async () => {
  resetHost();
  host.query.mockReturnValue({ ...success(remotePlan), isPending: true });
  {
    await using screen = await render(content("workflow"));
    await expect.element(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
  }
  host.query.mockReturnValue(
    success({ ...remotePlan, ref: { ...remotePlan.ref, proposalDigest: "e".repeat(64) } }),
  );
  {
    await using screen = await render(content("workflow"));
    await expect
      .element(screen.getByRole("button", { name: "Register read-only plan" }))
      .not.toBeInTheDocument();
  }
  host.query.mockReturnValue({
    data: null,
    isSuccess: false,
    isPending: false,
    error: "Proposal no longer available",
    refresh: host.refresh,
  });
  {
    await using screen = await render(content("workflow"));
    await expect
      .element(screen.getByText("Proposal no longer available", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Register read-only plan" }))
      .not.toBeInTheDocument();
  }
  host.query.mockReturnValue(success({ ...remotePlan, decision: "rejected" }));
  {
    await using screen = await render(content("workflow"));
    await expect.element(screen.getByRole("status")).toHaveTextContent("Rejected");
    await expect
      .element(screen.getByRole("button", { name: "Register read-only plan" }))
      .not.toBeInTheDocument();
  }
  host.query.mockReturnValue(success(remotePlan));
  host.permitted = false;
  {
    await using screen = await render(content("workflow"));
    await expect
      .element(screen.getByRole("button", { name: "Register read-only plan" }))
      .toBeDisabled();
  }
  expect(host.confirmPlan).not.toHaveBeenCalled();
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

it("reviews the exact paired read-only schedule before one combined human decision", async () => {
  resetHost();
  host.query.mockImplementation((atom) => success(atom === planQuery ? remotePlan : remoteDraft));
  await using screen = await render(content("automation"));
  screen.container.style.maxWidth = "375px";
  await expect.element(screen.getByText("paired-own-host", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("project:research", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Daily 09:30")).toBeVisible();
  await expect.element(screen.getByText("2.5 cost units", { exact: true })).toBeVisible();
  expect(screen.container.textContent).toContain("Paired Host model");
  expect(screen.container.textContent).not.toContain("Bot default model");
  await screen.getByText("Reviewed plan identity", { exact: true }).click();
  await expect.element(screen.getByText(plan.planDigest, { exact: true })).toBeVisible();
  expect(host.confirmDraft).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Approve read-only schedule" }).click();
  expect(host.confirmDraft).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      ...automationRef,
      remoteReadReview: {
        target: remoteTarget,
        planDigest: plan.planDigest,
        maxCostUnitsPerHour: 2.5,
      },
    },
  });
  expect(host.confirmPlan).not.toHaveBeenCalled();
});

it("does not approve a mismatched or refreshing remote scope or fall back to the ordinary decision", async () => {
  for (const value of [
    {
      ...remotePlan,
      plan: {
        ...remotePlan.plan,
        remoteReadTarget: { ...remoteTarget, remoteProjectId: "wrong-project" },
      },
    },
    { ...remotePlan, ref: { ...remotePlan.ref, proposalDigest: "e".repeat(64) } },
    { ...remotePlan, decision: "rejected" as const },
  ]) {
    resetHost();
    host.query.mockImplementation((atom) => success(atom === planQuery ? value : remoteDraft));
    await using screen = await render(content("automation"));
    await expect
      .element(screen.getByRole("button", { name: "Approve read-only schedule" }))
      .toBeDisabled();
    await expect
      .element(
        screen.getByText(
          "The reviewed remote scope is unavailable. Refresh or request a new proposal.",
        ),
      )
      .toBeVisible();
    expect(host.confirmDraft).not.toHaveBeenCalled();
  }
  resetHost();
  host.query.mockImplementation((atom) =>
    atom === planQuery ? { ...success(remotePlan), isPending: true } : success(remoteDraft),
  );
  await using refreshing = await render(content("automation"));
  await expect
    .element(refreshing.getByRole("button", { name: "Approve read-only schedule" }))
    .toBeDisabled();
  expect(host.confirmDraft).not.toHaveBeenCalled();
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

it("shows exact existing automation changes and does not apply before the human confirms", async () => {
  resetHost();
  const { draft: _draft, ...common } = automation as Extract<
    AutomationDraftDetails,
    { draft: unknown }
  >;
  const edited = {
    ...common,
    source: {
      sourceKind: "builtin.schedule",
      targetLabel: "Daily digest schedule",
      configurationDigest: "d".repeat(64),
      schedule: { type: "fixed_time", timeOfDay: "09:30" },
    },
    edit: {
      ruleId: "owned-rule",
      version: 2,
      grantId: "same-grant",
      grantRevision: 1,
      subscriptionId: "same-source",
      sourceVersion: 1,
      ruleDigest: "c".repeat(64),
      before: {
        title: "Daily digest",
        prompt: "Review all updates.",
        maxRunsPerHour: 2,
        status: "paused",
      },
      after: {
        title: "Focused digest",
        prompt: "Only unresolved items.",
        maxRunsPerHour: 1,
        status: "paused",
      },
    },
  } as unknown as AutomationDraftDetails;
  host.query.mockImplementation(() => success(edited));
  await using screen = await render(content("automation"));
  await expect.element(screen.getByText("Automation update proposal")).toBeVisible();
  await expect.element(screen.getByText("Review all updates.")).toBeVisible();
  await expect.element(screen.getByText("Only unresolved items.")).toBeVisible();
  await expect.element(screen.getByText("Focused digest")).toBeVisible();
  await expect.element(screen.getByText("Paused", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Activate automation" }))
    .not.toBeInTheDocument();
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await page.viewport(720, 680);
    screen.container.style.margin = "24px auto";
    screen.container.style.maxWidth = "580px";
    await document.fonts.ready;
    screen.container.setAttribute("data-ex-desktop", "");
    screen.container.setAttribute("data-exodus-shell", "");
    screen.container.setAttribute("data-exodus-theme", "grove");
    const previous = getAppearanceRuntimeSnapshot();
    const items = new Map<string, string>();
    const storage: Storage = {
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => {
        items.set(key, value);
      },
      removeItem: (key) => {
        items.delete(key);
      },
      clear: () => items.clear(),
      key: (index) => [...items.keys()][index] ?? null,
      get length() {
        return items.size;
      },
    };
    try {
      const colors: string[] = [];
      const buttonColors: string[] = [];
      for (const theme of ["mist", "wisteria"] as const) {
        applyPalettePreferences(
          { mode: "light", choices: { light: theme, dark: "ocean" }, custom: [] },
          { storage },
        );
        colors.push(
          getComputedStyle(screen.container.querySelector('[data-slot="workflow-proposal-card"]')!)
            .backgroundColor,
        );
        const action = Array.from(screen.container.querySelectorAll("button")).find(
          (b) => b.textContent === "Apply changes",
        )!;
        buttonColors.push(getComputedStyle(action).backgroundColor);
        await page.screenshot({
          path: ".workbench-previews/automation-edit-card-" + theme + ".png",
          animations: "disabled",
        });
      }
      expect(new Set(colors).size).toBe(2);
      expect(new Set(buttonColors).size).toBe(2);
    } finally {
      applyPalettePreferences(previous.palettes, { storage });
    }
  }
  expect(host.confirmDraft).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Apply changes" }).click();
  expect(host.confirmDraft).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: automationRef,
  });
  await expect.poll(() => host.refresh.mock.calls.length).toBe(1);
});

it("renders personal monitoring independently of automation and folds the verified subscription receipt", async () => {
  resetHost();
  const observation = {
    ref: automationRef,
    botId: "mira",
    projectId: null,
    decision: null,
    ruleStatus: null,
    observe: {
      title: "Memory monitor",
      source: {
        kind: "host_perception",
        condition: {
          belowBytes: 1073741824,
          belowSeconds: 60,
          recoverBytes: 2147483648,
          recoverSeconds: 30,
        },
      },
    },
    subscriptionStatus: null,
  };
  host.query.mockImplementation(() => success(observation));
  host.confirmDraft.mockResolvedValue(AsyncResult.success({ status: "subscribed" }));
  await using screen = await render(content("automation"));
  await expect.element(screen.getByText("Observation proposal")).toBeVisible();
  await expect.element(screen.getByText("Available device memory")).toBeVisible();
  await expect.element(screen.getByText("1.00 GB for 60 seconds")).toBeVisible();
  await expect.element(screen.getByText("2.00 GB for 30 seconds")).toBeVisible();
  await expect.element(screen.getByText("Personal · only you")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Activate automation" }))
    .not.toBeInTheDocument();
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await page.viewport(720, 560);
    screen.container.style.margin = "24px auto";
    screen.container.style.maxWidth = "580px";
    await document.fonts.ready;
    screen.container.setAttribute("data-ex-desktop", "");
    screen.container.setAttribute("data-exodus-shell", "");
    screen.container.setAttribute("data-exodus-theme", "grove");
    const previous = getAppearanceRuntimeSnapshot();
    const items = new Map<string, string>();
    const storage: Storage = {
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => {
        items.set(key, value);
      },
      removeItem: (key) => {
        items.delete(key);
      },
      clear: () => items.clear(),
      key: (index) => [...items.keys()][index] ?? null,
      get length() {
        return items.size;
      },
    };
    try {
      const colors: string[] = [];
      const buttonColors: string[] = [];
      for (const theme of ["mist", "wisteria"] as const) {
        applyPalettePreferences(
          { mode: "light", choices: { light: theme, dark: "ocean" }, custom: [] },
          { storage },
        );
        colors.push(
          getComputedStyle(screen.container.querySelector('[data-slot="workflow-proposal-card"]')!)
            .backgroundColor,
        );
        const action = Array.from(screen.container.querySelectorAll("button")).find(
          (b) => b.textContent === "Start monitoring",
        )!;
        buttonColors.push(getComputedStyle(action).backgroundColor);
        await page.screenshot({
          path: ".workbench-previews/observation-card-" + theme + ".png",
          animations: "disabled",
        });
      }
      expect(new Set(colors).size).toBe(2);
      expect(new Set(buttonColors).size).toBe(2);
    } finally {
      applyPalettePreferences(previous.palettes, { storage });
    }
  }
  await screen.getByRole("button", { name: "Start monitoring" }).click();
  expect(host.confirmDraft).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: automationRef,
  });
  host.query.mockImplementation(() =>
    success({
      ...observation,
      decision: { status: "subscribed" },
      subscriptionStatus: "active",
    }),
  );
  await screen.rerender(content("automation"));
  await expect
    .element(screen.getByRole("button", { name: "Memory monitor", exact: true }))
    .toBeVisible();
  await expect.element(screen.getByRole("status")).toHaveTextContent("Monitoring saved");
  await expect
    .element(screen.getByRole("button", { name: "Start monitoring" }))
    .not.toBeInTheDocument();
});

it("displays the exact reviewed project scope and explicit file-read request", async () => {
  resetHost();
  const reviewedPlan = {
    ...plan,
    plan: {
      ...plan.plan,
      botId: "mira",
      projectId: "project:research",
      nodes: [
        { id: "worker", kind: "worker", parameter: "Summarize", inputs: [] },
        {
          id: "result",
          kind: "output",
          parameter: "",
          inputs: [{ from: "worker", when: "always" }],
        },
      ],
    },
  };
  const reviewedDraft = {
    ...automation,
    projectId: "project:research",
    draft: {
      ...automation.draft,
      execution: { ...automation.draft.execution, readProjectFiles: true },
    },
  };
  host.query.mockImplementation((atom) =>
    success(atom === planQuery ? reviewedPlan : reviewedDraft),
  );
  await using planScreen = await render(content("workflow"));
  await expect.element(planScreen.getByText("Project scope · Research folder")).toBeVisible();
  await using draftScreen = await render(content("automation"));
  await expect
    .element(draftScreen.getByText("Requests read access to project files."))
    .toBeVisible();
  expect(host.confirmPlan).not.toHaveBeenCalled();
  expect(host.confirmDraft).not.toHaveBeenCalled();
});
