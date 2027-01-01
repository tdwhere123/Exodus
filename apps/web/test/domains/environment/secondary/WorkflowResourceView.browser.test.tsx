import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { usePrimaryEnvironmentId, useEnvironment } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import {
  useProjects,
  useQuietThreadShells,
  useAssistantMessageText,
} from "~/environments/entities";
import { useEnvironmentThread } from "~/environments/threads";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import * as Option from "effect/Option";
import { useEnvironmentScope } from "~/environments/access";
import { serverEnvironment } from "~/environments/server";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthTerminalOperateScope,
} from "@exodus/contracts/access";
import { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  WorkflowDefinitionFiles,
  WorkflowRun,
  WorkflowRunDetail,
  WorkflowStep,
  WorkflowRunsSnapshot,
} from "@exodus/contracts/workflow";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import WorkflowResourceView, {
  WorkflowWorkbench,
} from "~/domains/environment/secondary/WorkflowResourceView";
import { WorkflowRunTimeline } from "~/domains/environment/secondary/workflow/WorkflowRunTimeline";
import { WORKFLOW_WORKBENCH_RUN_ID } from "~/space/viewRegistry";
import { act, fakeTimers, render } from "../../../render";
import { makeWorkerBaseDomainState, BOT_ADA } from "../../work/worker/connected/workerTestFixtures";

const calls = {
  answer: vi.fn(),
  resume: vi.fn(),
  cancel: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
  start: vi.fn(),
  updateSettings: vi.fn(),
  canConfigure: true,
  watchClosed: vi.fn(),
  countsClosed: vi.fn(),
  writable: true,
};
vi.mock(import("~/environments/environments"), { spy: true });
vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock(import("~/rpc/atomHooks"), { spy: true });
vi.mock(import("~/environments/entities"), { spy: true });
vi.mock(import("~/environments/threads"), { spy: true });
vi.mock(import("~/environments/access"), { spy: true });
vi.mock(import("~/environments/server"), { spy: true });

vi.mocked(useEnvironment).mockImplementation(
  () => useAtomValue(host) as ReturnType<typeof useEnvironment>,
);
vi.mocked(useEnvironmentScope).mockImplementation((_environmentId, scope) =>
  scope === AuthSettingsWriteScope
    ? calls.canConfigure
    : (scope === AuthOrchestrationReadScope ||
        scope === AuthOrchestrationOperateScope ||
        scope === AuthTerminalOperateScope) &&
      calls.writable,
);
vi.mocked(useProjects).mockReturnValue([]);
vi.mocked(useQuietThreadShells).mockReturnValue([]);
vi.mocked(useAssistantMessageText).mockReturnValue(null);
vi.mocked(useEnvironmentThread).mockReturnValue({
  status: "empty",
  data: Option.none(),
  error: Option.none(),
} as ReturnType<typeof useEnvironmentThread>);
vi.mocked(useExodusDomainProjection).mockReturnValue({
  status: "ready",
  state: emptyDomainProjectionState,
  error: null,
});
Object.assign(serverEnvironment, {
  workflowsLive: () => live,
  workflowCounts: () => counts,
  workflowRun: ({ input }: { input: { runId: string } }) => detailQuery(input.runId),
  workflowDefinition: () => definitions,
});
const commands = new Map<unknown, typeof calls.answer>([
  [serverEnvironment.answerWorkflowQuestion, calls.answer],
  [serverEnvironment.resumeWorkflowRun, calls.resume],
  [serverEnvironment.cancelWorkflowRun, calls.cancel],
  [serverEnvironment.saveWorkflowDefinition, calls.save],
  [serverEnvironment.deleteWorkflowDefinition, calls.remove],
  [serverEnvironment.startWorkflow, calls.start],
  [serverEnvironment.updateSettings, calls.updateSettings],
]);
vi.mocked(useAtomCommand).mockImplementation((command) => {
  const send = commands.get(command);
  if (!send) throw new Error("Unexpected workflow command");
  return send;
});

initializeGT({ defaultLocale: "en", locales: ["en"] });
const environmentId = EnvironmentId.make("workflow-browser");
vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
function workflowHost(enabled: boolean | undefined, phase = "connected") {
  return {
    connection: { phase },
    serverConfig: enabled === undefined ? null : { settings: { workflowsEnabled: enabled } },
  };
}
const host = Atom.make(workflowHost(true)).pipe(Atom.keepAlive);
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
const definitions = Atom.make(AsyncResult.success(hostDefinitions)).pipe(Atom.keepAlive);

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

it("opens the pinned canvas, filters recent runs by version and never substitutes a different version", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  publish(registry, baseRun);
  const plan = {
    name: "release",
    version: 1,
    botId: null,
    nodes: [
      { id: "Build", kind: "read", parameter: "title", inputs: [] },
      {
        id: "Save",
        kind: "output",
        parameter: "artifact",
        inputs: [{ from: "Build", when: "always" }],
      },
    ],
  };
  const newer = {
    name: "release.2.flow.json",
    loadedPlanDigest: "b".repeat(64),
    workflows: ["release@2"],
    source: JSON.stringify({ ...plan, version: 2 }),
    problems: [],
  };
  registry.set(
    definitions,
    AsyncResult.success({
      ...hostDefinitions,
      files: [
        newer,
        {
          name: "release.1.flow.json",
          loadedPlanDigest: "a".repeat(64),
          workflows: ["release@1"],
          source: JSON.stringify(plan),
          problems: [],
        },
      ],
    }),
  );
  registry.set(
    snapshot,
    AsyncResult.success({
      runs: [{ ...baseRun, runId: "other", title: "Other release", version: 2 }, baseRun],
      workflows: [{ name: "release", version: 2, triggers: [] }],
      questions: [],
    }),
  );
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <WorkflowWorkbench
          environmentId={environmentId}
          initialRunId={null}
          initialWorkflowTag="release@1"
        />
      </GTProvider>
    </RegistryContext.Provider>,
  );
  await screen.getByRole("tab", { name: "Definitions" }).click();
  await expect.element(screen.getByRole("group", { name: "Workflow canvas" })).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Workflow", exact: true }))
    .toHaveValue("release@1");
  await screen.getByRole("button", { name: "View recent runs" }).click();
  await expect
    .element(screen.getByRole("button", { name: /Release build/ }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByText(/Other release/)).not.toBeInTheDocument();
  await screen.getByRole("searchbox").fill("other");
  await expect.element(screen.getByText("No matching recent runs.")).toBeVisible();
  await screen.getByRole("searchbox").fill("release");
  await expect.element(screen.getByRole("heading", { name: "Release build" })).toBeVisible();
  await act(() =>
    registry.set(definitions, AsyncResult.success({ ...hostDefinitions, files: [newer] })),
  );
  await screen.getByRole("tab", { name: "Definitions" }).click();
  await expect
    .element(screen.getByText("This workflow version is no longer registered."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Start workflow" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "All workflows" }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "Workflow", exact: true }))
    .toHaveValue("release@2");
  expect(calls.start).not.toHaveBeenCalled();
  expect(calls.save).not.toHaveBeenCalled();
});

it("switches between recent runs without starting or changing either run", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  const older = {
    ...baseRun,
    runId: "older",
    title: "Earlier release",
    status: "completed" as const,
    endedAt: timestamp,
  };
  publish(registry, older);
  publish(registry, baseRun);
  registry.set(
    snapshot,
    AsyncResult.success({
      runs: [baseRun, older],
      workflows: [{ name: baseRun.workflow, version: 1, triggers: [] }],
      questions: [],
    }),
  );
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Runs" }).click();
  for (const run of [older, baseRun]) {
    await screen.getByRole("button", { name: /Recent runs/ }).click();
    const row = screen.getByRole("button", { name: new RegExp(run.title) });
    await row.click();
    await expect.element(screen.getByRole("heading", { name: run.title })).toBeVisible();
    await screen.getByRole("button", { name: /Recent runs/ }).click();
    await expect.element(row).toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: /Recent runs/ }).click();
  }
  expect(calls.start).not.toHaveBeenCalled();
  expect(calls.cancel).not.toHaveBeenCalled();
});

it("reads run changes and requires server evidence for answer, resume, and cancellation", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  publish(registry, baseRun);
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Runs" }).click();
  await expect.element(screen.getByText("Running", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Build · 0 sec", exact: true }))
    .toBeVisible();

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
  await screen.getByRole("tab", { name: "Runs" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Build · 0 sec", exact: true }))
    .toBeVisible();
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
  await screen.getByRole("tab", { name: "Runs" }).click();
  await expect.element(screen.getByText("Build published")).toBeVisible();
});

it("surfaces access errors and never offers a write on a read-only connection", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  calls.writable = false;
  publish(registry, { ...baseRun, status: "waiting" });
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Runs" }).click();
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
  await screen.getByRole("tab", { name: "Runs" }).click();
  await expect.element(screen.getByText("No workflow definitions are registered.")).toBeVisible();
  await screen.getByRole("tab", { name: "Definitions" }).click();
  await screen.getByText("Advanced · Source code").click();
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

it("opens an editable canvas in an empty folder and saves the connected steps without starting", async () => {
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
  await expect.element(screen.getByRole("group", { name: "Workflow canvas" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Start workflow" }))
    .not.toBeInTheDocument();
  await screen.getByRole("textbox", { name: "Workflow name" }).fill("review");
  await screen.getByRole("combobox", { name: "Insert step" }).selectOptions("wait");
  await expect.element(screen.getByRole("button", { name: /wait1/ })).toBeVisible();
  expect(calls.save).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Save version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save version" }).click();
  expect(calls.save).toHaveBeenCalledWith({
    environmentId,
    input: {
      name: "review.1.flow.json",
      source: JSON.stringify(
        {
          name: "review",
          version: 1,
          botId: null,
          nodes: [
            { id: "review", kind: "decision", parameter: "Continue to the next step?", inputs: [] },
            {
              id: "wait1",
              kind: "wait",
              parameter: "60",
              inputs: [{ from: "review", when: "yes" }],
            },
            {
              id: "result",
              kind: "output",
              parameter: "",
              inputs: [{ from: "wait1", when: "always" }],
            },
          ],
        },
        null,
        2,
      ),
    },
  });
  expect(calls.start).not.toHaveBeenCalled();
});

it("keeps host script creation available under advanced options", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  registry.set(definitions, AsyncResult.success({ ...hostDefinitions, files: [] }));
  await using screen = await render(workbench(registry));
  await screen.getByText("Advanced · Create from source").click();
  await screen.getByRole("button", { name: "Create definition" }).click();
  expect(calls.save).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({ name: "draft.ts" }),
    }),
  );

  await act(() => registry.set(definitions, AsyncResult.success(hostDefinitions)));
  await screen.getByRole("combobox", { name: "Workflow" }).selectOptions("release@1");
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

it("keeps recorded runs read-only until the connected host confirms workflows are enabled", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  publish(registry, { ...baseRun, status: "waiting" });
  registry.set(host, workflowHost(undefined));
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Runs" }).click();
  const deploy = screen.getByRole("button", { name: "Deploy", exact: true });
  await expect.element(screen.getByText("Deploy this build?")).toBeVisible();
  await expect.element(deploy).toBeDisabled();
  await act(() => registry.set(host, workflowHost(true, "disconnected")));
  await expect.element(screen.getByText("Waiting for the environment connection…")).toBeVisible();
  await expect.element(deploy).toBeDisabled();
  expect(calls.answer).not.toHaveBeenCalled();
});

it("waits for host settings before opening definitions and preserves a draft across reconnect", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  registry.set(host, workflowHost(undefined));
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Definitions" }).click();
  const source = screen.getByRole("textbox", { name: "Workflow source for release.ts" });
  await expect.element(source).not.toBeInTheDocument();
  await expect.element(screen.getByText("Loading…")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Enable workflows on this host" }))
    .not.toBeInTheDocument();
  await act(() => registry.set(host, workflowHost(true)));
  await screen.getByText("Advanced · Source code").click();
  await source.fill("// local draft");
  const editor = source.element();
  const start = screen.getByRole("button", { name: "Start workflow" }).element();
  await act(() => registry.set(host, workflowHost(true, "disconnected")));
  await expect.element(editor).not.toBeVisible();
  await act(() => registry.set(host, workflowHost(undefined)));
  await expect.element(start).not.toBeVisible();
  await expect.element(start).toBeDisabled();
  await act(() => registry.set(host, workflowHost(true)));
  await expect.element(source).toHaveValue("// local draft");
  expect(calls.start).not.toHaveBeenCalled();
  expect(calls.save).not.toHaveBeenCalled();
});

it("requires explicit confirmation and host settings permission to enable the runtime", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  registry.set(host, workflowHost(false));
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
  registry.set(host, workflowHost(false));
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

it("previews structured suggestions without execution and saves only on confirmation", async () => {
  using fixture = workflowFixture();
  publish(fixture.registry, baseRun);
  await using screen = await render(workbench(fixture.registry));
  await screen.getByRole("tab", { name: "Definitions" }).click();
  await screen.getByRole("button", { name: "New workflow" }).click();
  await screen.getByText("Review a Bot suggestion").click();
  const proposal = screen.getByRole("textbox", { name: "Proposed workflow JSON" });
  await proposal.fill('{"source":"Exodus.workflow()"}');
  await screen.getByRole("button", { name: "Preview changes" }).click();
  await expect.element(screen.getByText("Invalid workflow suggestion")).toBeVisible();
  const plan = {
    name: "review",
    version: 4,
    botId: null,
    nodes: [
      { id: "notes", kind: "read", parameter: "title", inputs: [] },
      { id: "draft", kind: "output", parameter: "", inputs: [{ from: "notes", when: "always" }] },
    ],
  };
  await proposal.fill(JSON.stringify(plan));
  await screen.getByRole("button", { name: "Preview changes" }).click();
  await screen.getByText("Test step", { exact: true }).first().click();
  await screen.getByRole("textbox", { name: "Test input" }).fill('{"title":"preview"}');
  await screen.getByRole("button", { name: "Test step" }).click();
  await expect.element(screen.getByText('"preview"', { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Save version" }).click();
  expect(calls.save).not.toHaveBeenCalled();
  await page.getByRole("alertdialog").getByRole("button", { name: "Save version" }).click();
  expect(calls.save).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { name: "review.4.flow.json", source: JSON.stringify(plan, null, 2) },
  });
  expect(calls.start).not.toHaveBeenCalled();
});

it("inspects a recorded step on the canvas and dismisses it without resetting zoom or starting work", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  publish(registry, baseRun);
  const previous = registry.get(detail(baseRun.runId));
  if (previous._tag !== "Success") throw new Error("Expected run details");
  registry.set(
    detail(baseRun.runId),
    AsyncResult.success({
      ...previous.value,
      planInput: { title: "input title" },
      plan: {
        name: "release",
        version: 1,
        botId: null,
        nodes: [
          { id: "Build", kind: "read", parameter: "title", inputs: [] },
          {
            id: "Save",
            kind: "output",
            parameter: "",
            inputs: [{ from: "Build", when: "always" }],
          },
        ],
      },
      steps: previous.value.steps.map((step) => ({ ...step, result: "recorded result" })),
    }),
  );
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Runs" }).click();
  await expect.element(screen.getByRole("button", { name: "Timeline", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Flowchart", exact: true }).click();
  await screen.getByRole("button", { name: "Reset zoom" }).click();
  await screen.getByRole("button", { name: "Zoom in" }).click();
  await screen.getByRole("button", { name: "Locate current step" }).click();
  await expect.element(screen.getByText("Input", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Zoom in" }).click();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByText("Input", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText("125%")).toBeVisible();
  await screen.getByRole("button", { name: /Read field.*Build/ }).click();
  await expect.element(screen.getByText('"recorded result"', { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Fit workflow" }).click();
  expect(calls.start).not.toHaveBeenCalled();
  expect(calls.save).not.toHaveBeenCalled();
});

it("renders observed fork and return edges, branch inspection, and the completed-run scrubber", async () => {
  const at = (seconds: number) => new Date(Date.parse(timestamp) + seconds * 1000).toISOString();
  const row = (name: string, start: number, end: number) => ({
    name,
    kind: "step" as const,
    status: "completed" as const,
    attempts: 1,
    detail: null,
    result: name + " result",
    said: null,
    threadId: null,
    environmentId: null,
    startedAt: at(start),
    endedAt: at(end),
  });
  const nodes = [
    { id: "Collect", kind: "read" as const, parameter: "", inputs: [] },
    {
      id: "Research",
      kind: "read" as const,
      parameter: "",
      inputs: [{ from: "Collect", when: "always" as const }],
    },
    {
      id: "Outline",
      kind: "read" as const,
      parameter: "",
      inputs: [{ from: "Collect", when: "always" as const }],
    },
    {
      id: "Join",
      kind: "join" as const,
      parameter: "",
      inputs: [
        { from: "Research", when: "always" as const },
        { from: "Outline", when: "always" as const },
      ],
    },
  ];
  const steps = [
    row("Collect", 0, 2),
    row("Research", 2, 8),
    row("Outline", 2, 10),
    row("Join", 10, 11),
  ];
  const run = {
    ...baseRun,
    status: "completed" as const,
    endedAt: at(11),
    result: "Final verified result",
  };
  const select = vi.fn();
  const scene = (selected = "") => (
    <WorkflowRunTimeline
      run={run}
      steps={steps}
      nodes={nodes}
      selected={selected}
      onSelect={select}
    />
  );
  await using screen = await render(scene());
  expect(screen.container.querySelectorAll('[data-slot="workflow-track-links"] path')).toHaveLength(
    4,
  );
  expect(screen.container.querySelectorAll('[data-slot="workflow-track-row"]')).toHaveLength(3);
  await screen.getByRole("button", { name: "Research", exact: true }).click();
  expect(select).toHaveBeenCalledWith("Research");
  await screen.rerender(scene("Research"));
  await expect.element(screen.getByText("Research result", { exact: true })).toBeVisible();
  const slider = screen.getByRole("slider", { name: "Run playback position" });
  await expect.element(screen.getByText("Final verified result", { exact: true })).toBeVisible();
  await slider.fill("0.1");
  await expect
    .element(screen.getByText("Final verified result", { exact: true }))
    .not.toBeInTheDocument();
  expect(screen.container.querySelectorAll('[data-slot="workflow-track-bar"]')).toHaveLength(1);
  await expect
    .element(screen.getByText("Research result", { exact: true }))
    .not.toBeInTheDocument();
  await slider.fill("1");
  expect(screen.container.querySelectorAll('[data-slot="workflow-track-bar"]')).toHaveLength(4);
});

it("shows distinct Worker model brands on the corresponding lanes and in the summary", async () => {
  const at = (seconds: number) => new Date(Date.parse(timestamp) + seconds * 1000).toISOString();
  const row = (name: string, kind: "step" | "agent", start: number, end: number) => ({
    name,
    kind,
    status: "completed" as const,
    attempts: 1,
    detail: null,
    result: null,
    said: null,
    threadId: kind === "agent" ? "worker-" + name : null,
    environmentId: null,
    startedAt: at(start),
    endedAt: at(end),
  });
  const nodes = [
    { id: "Split", kind: "read" as const, parameter: "", inputs: [] },
    {
      id: "Research",
      kind: "worker" as const,
      parameter: "",
      inputs: [{ from: "Split", when: "always" as const }],
    },
    {
      id: "Review",
      kind: "worker" as const,
      parameter: "",
      inputs: [{ from: "Split", when: "always" as const }],
    },
    {
      id: "Join",
      kind: "join" as const,
      parameter: "",
      inputs: [
        { from: "Research", when: "always" as const },
        { from: "Review", when: "always" as const },
      ],
    },
  ];
  const steps = [
    row("Split", "step", 0, 2),
    row("Research", "agent", 2, 8),
    row("Review", "agent", 2, 10),
    row("Join", "step", 10, 11),
  ];
  const run = { ...baseRun, status: "completed" as const, endedAt: at(11) };
  const models = new Map([
    [
      "Research",
      { model: "openai/gpt-6.1-sol", providerInstanceId: "pi", executedModel: "gpt-6.1-sol" },
    ],
    [
      "Review",
      { model: "google/gemini-4-neon", providerInstanceId: "pi", executedModel: "gemini-4-neon" },
    ],
  ]);
  using fixture = workflowFixture();
  const { registry } = fixture;
  publish(registry, run);
  const previous = registry.get(detail(run.runId));
  if (previous._tag !== "Success") throw new Error("Expected run details");
  registry.set(
    detail(run.runId),
    AsyncResult.success({
      ...previous.value,
      plan: { name: "release", version: 1, botId: BotId.make("fixture-bot"), nodes },
      steps: steps.map((step) => ({
        ...step,
        ...(models.has(step.name) ? { modelEvidence: models.get(step.name)! } : {}),
      })),
    }),
  );
  await using screen = await render(workbench(registry));
  await screen.getByRole("tab", { name: "Runs" }).click();
  await expect.element(screen.getByText("gpt-6.1-sol", { exact: true })).toBeVisible();
  const header = screen.container.querySelector('[data-slot="workflow-model-summary"]')!;
  expect(header.querySelectorAll("[data-provider-mark]")).toHaveLength(2);
  const lane = [...screen.container.querySelectorAll('[data-slot="workflow-track-label"]')];
  expect(lane[0]?.querySelector("[data-provider-mark]")).toBeNull();
  expect(lane[1]?.querySelector("[data-provider-mark]")?.getAttribute("data-provider-mark")).toBe(
    "openai",
  );
  expect(
    lane[2]?.querySelector("svg[data-provider-mark]")?.getAttribute("data-provider-mark"),
  ).toBe("google");
  await expect.element(screen.getByText("gpt-6.1-sol", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("gemini-4-neon", { exact: true })).toBeVisible();
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await page.viewport(1100, 780);
    await document.fonts.ready;
    await page.screenshot({
      path: ".workbench-previews/workflow-model-lanes.png",
      animations: "disabled",
    });
  }
  await screen.getByRole("button", { name: "Flowchart", exact: true }).click();
  await expect.element(screen.getByRole("group", { name: "Workflow canvas" })).toBeVisible();
  expect(
    screen.container.querySelector('[data-node="Research"] [data-provider-mark="openai"]'),
  ).not.toBeNull();
  expect(
    screen.container.querySelector('[data-node="Review"] [data-provider-mark="google"]'),
  ).not.toBeNull();
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await page.screenshot({
      path: ".workbench-previews/workflow-model-canvas.png",
      animations: "disabled",
    });
  }
  await screen.getByRole("button", { name: "Timeline", exact: true }).click();
  const latest = registry.get(detail(run.runId));
  if (latest._tag !== "Success") throw new Error("Expected persisted run details");
  await act(() =>
    registry.set(
      detail(run.runId),
      AsyncResult.success({
        ...latest.value,
        steps: latest.value.steps.map((step) => (step.name === "Review" ? steps[2]! : step)),
      }),
    ),
  );
  await expect.element(screen.getByText("Some models are unknown", { exact: true })).toBeVisible();
  expect(
    screen.container.querySelector(
      '[data-slot="workflow-track-label"] [data-provider-mark="google"]',
    ),
  ).toBeNull();
  await expect.element(screen.getByText("gemini-4-neon", { exact: true })).not.toBeInTheDocument();
});

it("advances the live playhead within a stable ruler and visibly distinguishes active parallel steps", async () => {
  using _timers = fakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  const at = (seconds: number) => new Date(Date.parse(timestamp) + seconds * 1000).toISOString();
  const rows: WorkflowStep[] = [
    {
      name: "Collect",
      kind: "step" as const,
      status: "completed" as const,
      attempts: 1,
      detail: null,
      result: null,
      said: null,
      threadId: null,
      environmentId: null,
      startedAt: at(0),
      endedAt: at(1),
    },
    {
      name: "Research",
      modelEvidence: {
        model: "openai/gpt-6.1-sol",
        providerInstanceId: "pi",
        runId: "research-run",
      },
      kind: "agent" as const,
      status: "running" as const,
      attempts: 1,
      detail: null,
      result: null,
      said: null,
      threadId: "research-thread",
      environmentId: null,
      startedAt: at(1),
      endedAt: null,
    },
    {
      name: "Outline",
      modelEvidence: {
        model: "google/gemini-4-neon",
        providerInstanceId: "pi",
        runId: "outline-run",
      },
      kind: "agent" as const,
      status: "running" as const,
      attempts: 1,
      detail: null,
      result: null,
      said: null,
      threadId: "outline-thread",
      environmentId: null,
      startedAt: at(1),
      endedAt: null,
    },
  ];
  const run = {
    ...baseRun,
    startedAt: at(0),
    updatedAt: at(0),
    status: "running" as const,
    endedAt: null,
  };
  const row = (
    id: string,
    type: string,
    text: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    sourceThreadId: "outline-thread",
    sourceItemId: id,
    visibility: "local",
    item: {
      type,
      text,
      threadId: "outline-thread",
      runId: "outline-run",
      status: "running",
      nodeId: "attempt-root",
      ...overrides,
    },
  });
  const projection = {
    thread: { id: "outline-thread" },
    runs: [
      {
        id: "outline-run",
        threadId: "outline-thread",
        activeAttemptId: "attempt",
        startedAt: at(1),
        completedAt: null,
      },
    ],
    attempts: [{ id: "attempt", runId: "outline-run", rootNodeId: "attempt-root" }],
    nodes: [{ id: "attempt-root", runId: "outline-run", rootNodeId: "attempt-root" }],
    providerTurns: [],
    messages: [],
    visibleTurnItems: [
      row(
        "public",
        "assistant_message",
        "I gathered the source material. Now I’m organizing the key findings into the release outline.",
      ),
      row("private", "reasoning", "PRIVATE_REASONING"),
      row("other", "assistant_message", "OTHER_RUN", { runId: "other-run" }),
      row("user", "user_message", "USER_PROMPT"),
      row("tool", "file_search", "TOOL_PAYLOAD"),
    ],
  } as unknown as ExecutionThreadProjection;
  vi.mocked(useEnvironmentThread).mockImplementation(
    (env, thread) =>
      ({
        status: env === environmentId && thread === "outline-thread" ? "live" : "empty",
        data:
          env === environmentId && thread === "outline-thread"
            ? Option.some(projection)
            : Option.none(),
        error: Option.none(),
      }) as ReturnType<typeof useEnvironmentThread>,
  );
  vi.mocked(useAssistantMessageText).mockImplementation((ref, itemId) =>
    ref?.threadId === "outline-thread" && itemId === "public"
      ? "I gathered the source material. Now I’m organizing the key findings into the release outline."
      : null,
  );
  const models = new Map(
    rows.flatMap((step) => (step.modelEvidence ? [[step.name, step.modelEvidence] as const] : [])),
  );
  const scene = (connected = true) => (
    <WorkflowRunTimeline
      run={run}
      steps={rows}
      environmentId={environmentId}
      models={models}
      observedAt={at(2)}
      connected={connected}
      selected=""
      onSelect={vi.fn()}
    />
  );
  await using screen = await render(scene());
  await expect.element(screen.getByText("Research · Outline", { exact: true })).toBeVisible();
  const worker = screen.container.querySelector('[data-slot="workflow-worker-monitor"]')!;
  expect(worker.textContent).toContain("I gathered the source material.");
  expect(worker.textContent).toContain("Searching files");
  expect(worker.textContent).not.toMatch(/PRIVATE_REASONING|OTHER_RUN|USER_PROMPT|TOOL_PAYLOAD/);
  expect(
    screen.container.querySelectorAll('[data-slot="workflow-track-label"] [data-provider-mark]'),
  ).toHaveLength(2);
  expect(
    screen.container.querySelectorAll(
      '[data-slot="workflow-track-transcript"] [data-provider-mark]',
    ),
  ).toHaveLength(3);
  const playhead = screen.container.querySelector<HTMLElement>(
    '[data-slot="workflow-track-playhead"]',
  )!;
  const completed = screen.container.querySelector<HTMLElement>(
    '[data-slot="workflow-track-bar"][data-status="completed"]',
  )!;
  const initial = Number.parseFloat(playhead.style.insetInlineStart);
  const width = completed.style.inlineSize;
  expect(initial).toBeLessThan(70);
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await page.viewport(1100, 780);
    await page.screenshot({
      path: ".workbench-previews/workflow-live-early.png",
      animations: "disabled",
    });
  }
  await act(() => vi.advanceTimersByTime(240));
  expect(Number.parseFloat(playhead.style.insetInlineStart)).toBeGreaterThan(initial + 1);
  expect(completed.style.inlineSize).toBe(width);
  if (import.meta.env.VITE_EXODUS_WORKFLOW_CAPTURE === "1") {
    await act(() => vi.advanceTimersByTime(3200));
    await page.screenshot({
      path: ".workbench-previews/workflow-live-later.png",
      animations: "disabled",
    });
  }
  await screen.rerender(scene(false));
  expect(
    screen.container.querySelector('[data-slot="workflow-worker-monitor"]')?.textContent,
  ).not.toContain("I gathered");
  const frozen = playhead.style.insetInlineStart;
  await act(() => vi.advanceTimersByTime(300));
  expect(playhead.style.insetInlineStart).toBe(frozen);
  vi.mocked(useEnvironmentThread).mockReturnValue({
    status: "empty",
    data: Option.none(),
    error: Option.none(),
  } as ReturnType<typeof useEnvironmentThread>);
  vi.mocked(useAssistantMessageText).mockReturnValue(null);
});

it("requires a freshly verified loaded identity and a separate review for a read-only paired run", async () => {
  using fixture = workflowFixture();
  const { registry } = fixture;
  const target = { environmentId: "own-paired-host", remoteProjectId: "project:review" };
  const digest = "a".repeat(64);
  const plan = {
    name: "reviewed",
    version: 1,
    botId: BOT_ADA,
    projectId: null,
    remoteReadTarget: target,
    nodes: [
      { id: "read", kind: "worker", parameter: "Summarize documents", inputs: [] },
      { id: "result", kind: "output", parameter: "", inputs: [{ from: "read", when: "always" }] },
    ],
  };
  const file = {
    name: "reviewed.1.flow.json",
    workflows: ["reviewed@1"],
    source: JSON.stringify(plan),
    problems: [],
    loadedPlanDigest: digest,
  };
  vi.mocked(useExodusDomainProjection).mockReturnValue({
    status: "ready",
    state: makeWorkerBaseDomainState(),
    error: null,
  });
  try {
    registry.set(definitions, AsyncResult.success({ ...hostDefinitions, files: [file] }));
    await using screen = await render(workbench(registry));
    await screen.getByRole("tab", { name: "Definitions" }).click();
    await expect
      .element(screen.getByText("Paired Host · own-paired-host", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByText("Read-only project · project:review", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Start workflow", exact: true }))
      .not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Start read-only run" });
    await trigger.click();
    expect(calls.start).not.toHaveBeenCalled();
    const { loadedPlanDigest: _digest, ...unverified } = file;
    await act(() =>
      registry.set(
        definitions,
        AsyncResult.success({ ...hostDefinitions, revision: 2, files: [unverified] }),
      ),
    );
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await expect.element(trigger).toBeDisabled();
    expect(calls.start).not.toHaveBeenCalled();
    await act(() =>
      registry.set(
        definitions,
        AsyncResult.success({ ...hostDefinitions, revision: 3, files: [file] }),
      ),
    );
    await trigger.click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Start read-only run" })
      .click();
    expect(calls.start).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        workflow: "reviewed",
        version: 1,
        responsibleBotId: BOT_ADA,
        projectId: null,
        input: {},
        idempotencyKey: expect.any(String),
        remoteReadApproval: { target, planDigest: digest },
      },
    });
  } finally {
    vi.mocked(useExodusDomainProjection).mockReturnValue({
      status: "ready",
      state: emptyDomainProjectionState,
      error: null,
    });
  }
});
