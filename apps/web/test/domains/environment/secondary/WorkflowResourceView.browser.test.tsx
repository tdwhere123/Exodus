import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
} from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkflowDefinitionFiles,
  WorkflowRun,
  WorkflowRunDetail,
  WorkflowRunsSnapshot,
} from "@exodus/contracts/workflow";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import WorkflowResourceView from "~/domains/environment/secondary/WorkflowResourceView";
import { WORKFLOW_WORKBENCH_RUN_ID } from "~/space/viewRegistry";
import { act, render } from "../../../render";

const calls = vi.hoisted(() => ({
  answer: vi.fn(),
  resume: vi.fn(),
  cancel: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  start: vi.fn(),
  updateSettings: vi.fn(),
  enabled: true,
  canConfigure: true,
  watchClosed: vi.fn(),
  countsClosed: vi.fn(),
  connection: "connected",
  writable: true,
}));
vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => environmentId,
  useEnvironment: () => ({
    connection: { phase: calls.connection },
    serverConfig: { settings: { workflowsEnabled: calls.enabled } },
  }),
}));
vi.mock("~/environments/access", () => ({
  useEnvironmentScope: (_environmentId: string, scope: string) =>
    scope === AuthSettingsWriteScope
      ? calls.canConfigure
      : (scope === AuthOrchestrationOperateScope || scope === AuthTerminalOperateScope) &&
        calls.writable,
}));
vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (send: unknown) => send,
}));
vi.mock("~/environments/server", () => ({
  serverEnvironment: {
    workflowsLive: () => live,
    workflowCounts: () => counts,
    workflowRun: ({ input }: { input: { runId: string } }) => detailQuery(input.runId),
    workflowDefinition: () => definitions,
    answerWorkflowQuestion: calls.answer,
    resumeWorkflowRun: calls.resume,
    cancelWorkflowRun: calls.cancel,
    saveWorkflowDefinition: calls.save,
    deleteWorkflowDefinition: calls.remove,
    startWorkflow: calls.start,
    updateSettings: calls.updateSettings,
  },
}));
vi.mock("~/environments/entities", () => ({
  useProjects: () => [],
}));
vi.mock("~/environments/exodus", async () => {
  const { emptyDomainProjectionState } = await import("@exodus/client-runtime/protocol/projection");
  return {
    useExodusDomainProjection: () => ({
      status: "ready" as const,
      state: emptyDomainProjectionState,
      error: null,
    }),
  };
});

initializeGT({ defaultLocale: "en", locales: ["en"] });
const environmentId = EnvironmentId.make("workflow-browser");
const timestamp = "2026-11-25T03:00:00.000Z";
const baseRun: WorkflowRun = {
  runId: "releases-1",
  title: "Release build",
  workflow: "release",
  version: 1,
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: timestamp,
  updatedAt: timestamp,
  endedAt: null,
};
const question = {
  runId: baseRun.runId,
  name: "deploy",
  askedAt: timestamp,
  request: { title: "Deploy this build?", choices: ["Deploy", "Skip deployment"] },
  thread: null,
};
const snapshot = Atom.make<AsyncResult.AsyncResult<WorkflowRunsSnapshot, Error>>(
  AsyncResult.initial(),
).pipe(Atom.keepAlive);
const live = Atom.make((get) => {
  get.addFinalizer(calls.watchClosed);
  return get(snapshot);
}).pipe(Atom.setIdleTTL(0));
const counts = Atom.make((get) => {
  get.addFinalizer(calls.countsClosed);
  return AsyncResult.success({ needsYou: 0, active: 1, total: 1 });
}).pipe(Atom.setIdleTTL(0));
const detail = Atom.family((_runId: string) =>
  Atom.make<AsyncResult.AsyncResult<WorkflowRunDetail, Error>>(AsyncResult.initial()).pipe(
    Atom.keepAlive,
  ),
);
const detailQuery = Atom.family((runId: string) => Atom.make((get) => get(detail(runId))));
const hostDefinitions: WorkflowDefinitionFiles = {
  directory: "/isolated/workflows",
  single: false,
  files: [{ name: "release.ts", source: "// workflow", workflows: ["release@1"], problems: [] }],
  problems: [],
  revision: 1,
  problem: null,
};
const definitions = Atom.make(AsyncResult.success(hostDefinitions));

function workbench(registry: AtomRegistry.AtomRegistry, visible = true) {
  return (
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <WorkflowResourceView
          resource={{ kind: "workflow", runId: WORKFLOW_WORKBENCH_RUN_ID }}
          container="resources"
          visible={visible}
        />
      </GTProvider>
    </RegistryContext.Provider>
  );
}

function publish(registry: AtomRegistry.AtomRegistry, run: WorkflowRun) {
  registry.set(
    snapshot,
    AsyncResult.success({
      runs: [run],
      workflows: [{ name: run.workflow, version: run.version, triggers: [] }],
      questions: run.status === "waiting" ? [question] : [],
    }),
  );
  registry.set(
    detail(run.runId),
    AsyncResult.success({
      run,
      steps: [
        {
          name: "Build",
          kind: "step",
          status: run.status === "paused" ? "failed" : "completed",
          detail: run.status === "paused" ? "Build exited with code 1" : null,
          result: null,
          threadId: null,
          environmentId: null,
          attempts: 1,
          said: null,
          startedAt: timestamp,
          endedAt: timestamp,
        },
      ],
      references: [],
    }),
  );
}

function workflowFixture() {
  const registry = AtomRegistry.make();
  vi.clearAllMocks();
  calls.writable = true;
  calls.connection = "connected";
  calls.enabled = true;
  calls.canConfigure = true;
  calls.updateSettings.mockResolvedValue(AsyncResult.success({ workflowsEnabled: true }));
  calls.answer.mockResolvedValue(AsyncResult.success(undefined));
  calls.resume.mockResolvedValue(AsyncResult.success(undefined));
  calls.cancel.mockResolvedValue(AsyncResult.success(undefined));
  calls.save.mockResolvedValue(AsyncResult.success({ changed: true, problems: [] }));
  calls.remove.mockResolvedValue(AsyncResult.success({ changed: true, problems: [] }));
  calls.start.mockResolvedValue(AsyncResult.success({ runId: "run-started" }));
  return { registry, [Symbol.dispose]: () => registry.dispose() };
}

it("reads run changes and requires server evidence for answer, resume, and cancellation", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  publish(registry, baseRun);
  await using screen = await render(workbench(registry));
  await expect.element(screen.getByText("1 active")).toBeVisible();
  await expect.element(screen.getByText("Build", { exact: true })).toBeVisible();

  await act(() =>
    publish(registry, { ...baseRun, status: "waiting", detail: "Waiting for deploy" }),
  );
  await expect.element(screen.getByText("Waiting for deploy")).toBeVisible();
  await screen.getByRole("button", { name: "Deploy", exact: true }).click();
  expect(calls.answer).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { runId: baseRun.runId, name: "deploy", choice: "Deploy" },
  });
  await expect.element(screen.getByText("Deploy this build?")).toBeVisible();

  await act(() => publish(registry, { ...baseRun, status: "paused", detail: "Step failed" }));
  await expect.element(screen.getByText("Build exited with code 1")).toBeVisible();
  await screen.getByRole("button", { name: "Resume run" }).click();
  expect(calls.resume).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { runId: baseRun.runId },
  });
  await expect.element(screen.getByText("Step failed")).toBeVisible();

  await screen.getByRole("button", { name: "Cancel run" }).click();
  expect(calls.cancel).not.toHaveBeenCalled();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel run" }).click();
  expect(calls.cancel).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { runId: baseRun.runId },
  });
  await act(() => publish(registry, { ...baseRun, status: "cancelled", endedAt: timestamp }));
  await expect.element(screen.getByRole("button", { name: "Cancel run" })).not.toBeInTheDocument();
});

it("releases UI subscriptions when closed and reopens onto the server's current result", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  publish(registry, baseRun);
  await using screen = await render(workbench(registry));
  await expect.element(screen.getByText("Build", { exact: true })).toBeVisible();
  const watchesBeforeClose = calls.watchClosed.mock.calls.length;
  const countsBeforeClose = calls.countsClosed.mock.calls.length;

  await screen.rerender(workbench(registry, false));
  await expect.poll(() => calls.watchClosed.mock.calls.length).toBeGreaterThan(watchesBeforeClose);
  await expect.poll(() => calls.countsClosed.mock.calls.length).toBeGreaterThan(countsBeforeClose);
  expect(calls.cancel).not.toHaveBeenCalled();
  expect(calls.resume).not.toHaveBeenCalled();

  await act(() =>
    publish(registry, {
      ...baseRun,
      status: "completed",
      endedAt: timestamp,
      result: "Build published",
    }),
  );
  await screen.rerender(workbench(registry));
  await expect.element(screen.getByText("Build published")).toBeVisible();
});

it("surfaces access errors and never offers a write on a read-only connection", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  calls.writable = false;
  publish(registry, { ...baseRun, status: "waiting" });
  await using screen = await render(workbench(registry));
  await expect.element(screen.getByRole("button", { name: "Deploy", exact: true })).toBeDisabled();

  await act(() =>
    registry.set(detail(baseRun.runId), AsyncResult.failure(Cause.fail(new Error("Read denied")))),
  );
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Deploy", exact: true }))
    .not.toBeInTheDocument();
  expect(calls.answer).not.toHaveBeenCalled();
});

it("reads the no-definitions state and confirms exact host definition edits and deletes", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  registry.set(snapshot, AsyncResult.success({ runs: [], workflows: [], questions: [] }));
  await using screen = await render(workbench(registry));
  await expect.element(screen.getByText("No workflow definitions are registered.")).toBeVisible();
  await screen.getByRole("tab", { name: "Definitions" }).click();
  await screen
    .getByRole("textbox", { name: "Workflow source for release.ts" })
    .fill("// updated workflow");
  await screen.getByRole("button", { name: "Save definition" }).click();
  expect(calls.save).not.toHaveBeenCalled();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save definition" }).click();
  expect(calls.save).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { name: "release.ts", source: "// updated workflow" },
  });
  await expect.element(screen.getByText("File changed.")).toBeVisible();

  await screen.getByRole("button", { name: "Delete definition" }).click();
  expect(calls.remove).not.toHaveBeenCalled();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete definition" }).click();
  expect(calls.remove).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { name: "release.ts" },
  });
});

it("creates a definition in an empty folder and starts the named workflow", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Definitions" }).click();
  await act(() =>
    registry.set(
      definitions,
      AsyncResult.success({ ...hostDefinitions, files: [], problems: [], problem: null }),
    ),
  );
  await expect
    .element(
      screen.getByText("This folder has no workflow files. Create one to enable a definition."),
    )
    .toBeVisible();
  await screen.getByRole("button", { name: "Create definition" }).click();
  expect(calls.save).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({ name: "draft.ts" }),
    }),
  );

  await act(() => registry.set(definitions, AsyncResult.success(hostDefinitions)));
  await screen.getByRole("combobox", { name: "Workflow" }).fill("release@1");
  await screen.getByRole("button", { name: "Start workflow" }).click();
  expect(calls.start).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({
        workflow: "release",
        version: 1,
        responsibleBotId: null,
        projectId: null,
      }),
    }),
  );
  await expect.element(screen.getByText("Started run-started.")).toBeVisible();
});

it("requires explicit confirmation and host settings permission to enable the runtime", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  calls.enabled = false;
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Definitions" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Start workflow" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Enable workflows on this host" }).click();
  const dialog = page.getByRole("alertdialog");
  expect(calls.updateSettings).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Enable workflows on this host" }).click();
  expect(calls.updateSettings).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { patch: { workflowsEnabled: true } },
  });
});

it("shows the host settings blocker without offering a write to a read-only client", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  calls.enabled = false;
  calls.canConfigure = false;
  await using screen = await render(workbench(registry));
  await expect
    .element(screen.getByText("Someone with permission to change host settings must enable it."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Enable workflows on this host" }))
    .not.toBeInTheDocument();
  expect(calls.updateSettings).not.toHaveBeenCalled();
});
