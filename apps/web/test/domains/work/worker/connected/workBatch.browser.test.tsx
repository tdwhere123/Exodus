import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { AuthOrchestrationReadScope, type AuthSessionState } from "@exodus/contracts/access";
import type { WorkerDispatchAnchorL1 } from "@exodus/contracts/conversation";
import {
  AnchorId,
  EntityVersion,
  ProjectId,
  EnvironmentId,
  ThreadId,
  NonNegativeInt,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  WorkBatchRequest,
  WorkBatchResponse,
  WorkDetailFound,
  WorkHistoryResponse,
} from "@exodus/contracts/work";
import { Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../../render";
import {
  BOT_ADA,
  BIND_MAIN,
  CONV_MAIN,
  TEST_ISO_TS,
  makeWorkerBaseDomainState,
  makeWorkerItem,
  makeWorkerAttempt,
} from "./workerTestFixtures";

const mocks = vi.hoisted(() => ({
  batchCommand: {},
  historyCommand: {},
  batch: vi.fn(),
  history: vi.fn(),
}));
const hostA = EnvironmentId.make("batch-host-a");
const hostB = EnvironmentId.make("batch-host-b");
const primary = Atom.make(hostA);
const generation = Atom.make(1);
const allowed = Atom.make(true);
const domain = Atom.make<DomainProjectionState>(emptyDomainProjectionState);
const session: AuthSessionState = {
  authenticated: true,
  localSubjectId: "owner",
  scopes: [AuthOrchestrationReadScope],
  permissions: [AuthOrchestrationReadScope],
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
};
const verifiedSession = Atom.make<AuthSessionState | "unauthenticated" | null>(session);

vi.mock("@exodus/client-runtime/work", async (original) => ({
  ...(await original<typeof import("@exodus/client-runtime/work")>()),
  createWorkBatchQuery: () => mocks.batchCommand,
  createWorkHistoryQuery: () => mocks.historyCommand,
}));
vi.mock("~/connection/catalog", async (original) => {
  const actual = await original<typeof import("~/connection/catalog")>();
  return {
    ...actual,
    environmentCatalog: { ...actual.environmentCatalog, sessionGenerationAtom: () => generation },
  };
});
vi.mock("~/environments/access", async (original) => {
  const actual = await original<typeof import("~/environments/access")>();
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      verifiedSessionAtom: () => verifiedSession,
    },
    useEnvironmentScope: (_host: EnvironmentId | null, scope: string) =>
      useAtomValue(allowed) && scope === AuthOrchestrationReadScope,
  };
});
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => useAtomValue(primary),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({ status: "ready", state: useAtomValue(domain), error: null }),
  useExodusPassivePhysicalResource: () => ({ waitSummary: null, admission: { state: null } }),
  useExodusDispatchCommand: () => vi.fn(),
}));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: unknown) =>
    command === mocks.batchCommand
      ? mocks.batch
      : command === mocks.historyCommand
        ? mocks.history
        : vi.fn(),
}));

import { ConnectedWorkerDelegation } from "~/domains/work/worker/connected/ConnectedWorkerDelegation";
import {
  readTimelineWorkBatch,
  readProjectWorktreeBatch,
  useProjectWorktreeBatch,
} from "~/environments/workBatch";
import { useCompanionRecentWork } from "~/domains/relations/companion/companionRecentWork";
import { CompanionCard } from "~/domains/relations/companion/CompanionCard";
import { IsolatedCopyContext } from "~/domains/git/workbench/WorkspaceCopySelector";
import { userEvent } from "vite-plus/test/browser";

const id = WorkItemId.make("cold-work");
const detail = (workItemId: WorkItemId, title: string): WorkDetailFound => ({
  kind: "found",
  workItem: makeWorkerItem({
    workItemId,
    title,
    goal: title,
    status: "completed",
    currentAttemptId: null,
  }),
  currentAttempt: null,
  latestDelivery: null,
  workerBinding: null,
});
const response = (item: WorkDetailFound, seq = 10): WorkBatchResponse => ({
  kind: "rows",
  items: [item],
  asOfSequence: seq,
});
const success = <A,>(value: A) => ({ _tag: "Success" as const, value });
const anchor: WorkerDispatchAnchorL1 = {
  kind: "worker_dispatch",
  anchorId: AnchorId.make("anchor"),
  conversationId: CONV_MAIN,
  bindingId: BIND_MAIN,
  threadId: ThreadId.make("main-thread"),
  turnItemId: null,
  title: "Anchor",
  projectId: null,
  displayOrder: NonNegativeInt.make(1),
  anchoredAt: TEST_ISO_TS,
  workItemId: id,
  responsibleBotId: BOT_ADA,
  workStatus: "completed",
  waitingReason: null,
};

function setup() {
  const registry = AtomRegistry.make();
  registry.set(domain, makeWorkerBaseDomainState());
  registry.set(primary, hostA);
  registry.set(generation, 1);
  registry.set(verifiedSession, session);
  registry.set(allowed, true);
  mocks.batch.mockReset();
  mocks.history.mockReset();
  const wrap = (child: React.ReactNode) => (
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        {child}
      </GTProvider>
    </RegistryContext.Provider>
  );
  return { registry, wrap };
}

it("reads every bounded anchor batch, discards all rows from a stale boundary and restarts once", async () => {
  const ids = Array.from({ length: 51 }, (_, i) => WorkItemId.make("archive-" + i));
  let n = 0;
  const read = vi.fn(async (input: WorkBatchRequest): Promise<WorkBatchResponse> => {
    n++;
    if (!("workItemIds" in input)) return { kind: "denied" };
    if (n === 2) return { kind: "stale" } as const;
    return {
      kind: "rows",
      items: input.workItemIds.map((id) => detail(id, "Delivered " + id)),
      asOfSequence: n === 1 ? 4 : 8,
    } as const;
  });
  const input = { conversationId: CONV_MAIN, bindingId: BIND_MAIN, workItemIds: ids };
  const result = await readTimelineWorkBatch(input, read, new AbortController().signal);
  expect(
    read.mock.calls.map(([request]) => [
      "workItemIds" in request ? request.workItemIds.length : 0,
      request.asOfSequence,
    ]),
  ).toEqual([
    [50, undefined],
    [1, 4],
    [50, undefined],
    [1, 8],
  ]);
  expect(
    result.kind === "ready" ? result.items.map(({ workItem }) => workItem.workItemId) : null,
  ).toEqual(ids);
  expect(
    await readTimelineWorkBatch(
      input,
      async () => ({
        kind: "rows",
        items: [detail(WorkItemId.make("not-requested"), "Wrong")],
        asOfSequence: 8,
      }),
      new AbortController().signal,
    ),
  ).toEqual({ kind: "error" });
});

it("renders the real connected timeline Worker from an exact cold query, not stale data after Host or access change", async () => {
  const { registry, wrap } = setup();
  const delayed = Promise.withResolvers<ReturnType<typeof success<WorkBatchResponse>>>();
  mocks.batch
    .mockImplementationOnce(() => delayed.promise)
    .mockResolvedValueOnce(success(response(detail(id, "Cold B"))))
    .mockResolvedValueOnce(success(response(detail(id, "New cold revision"), 11)));
  await using screen = await render(
    wrap(
      <ConnectedWorkerDelegation
        anchors={[anchor]}
        conversationId={CONV_MAIN}
        bindingId={BIND_MAIN}
      />,
    ),
  );
  await expect.poll(() => mocks.batch.mock.calls.length).toBe(1);
  expect(mocks.batch.mock.calls[0]?.[0]).toEqual({
    environmentId: hostA,
    input: { conversationId: CONV_MAIN, bindingId: BIND_MAIN, workItemIds: [id] },
  });
  await act(() => registry.set(primary, hostB));
  await expect.element(screen.getByText("Cold B", { exact: true })).toBeVisible();
  await act(() => {
    delayed.resolve(success(response(detail(id, "Stale A"))));
  });
  await expect.element(screen.getByText("Stale A", { exact: true })).not.toBeInTheDocument();
  expect(registry.get(domain).workItems).toEqual({});
  await act(() => registry.set(domain, { ...registry.get(domain), workRevision: 11 }));
  await expect.element(screen.getByText("New cold revision", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Cold B", { exact: true })).not.toBeInTheDocument();
  await act(() => registry.set(allowed, false));
  await expect.element(screen.getByText("Unable to load delegated Workers.")).toBeVisible();
  await expect
    .element(screen.getByText("New cold revision", { exact: true }))
    .not.toBeInTheDocument();
});

function RecentCompanion() {
  const host = useAtomValue(primary);
  const state = useAtomValue(domain);
  const { recentWork, recentWorkStatus, retryRecentWork } = useCompanionRecentWork(
    host,
    BOT_ADA,
    CONV_MAIN,
    state,
  );
  return (
    <CompanionCard
      bot={{
        id: BOT_ADA,
        displayName: "Ada",
        project: null,
        contextUsage: null,
        persona: null,
        skills: [],
        runningWorkers: [],
        recentWork,
        recentWorkStatus,
      }}
      onRetryRecentWork={retryRecentWork}
    />
  );
}
it("shows only the completed own-Main history read in the actual companion card", async () => {
  const { registry, wrap } = setup();
  const page: WorkHistoryResponse = {
    kind: "page",
    items: [detail(id, "Recent cold result")],
    nextCursor: null,
    totalCount: 5,
    filteredCount: 1,
    completedCount: 1,
    responsibleBotIds: [BOT_ADA],
    asOfSequence: 10,
  };
  mocks.history
    .mockResolvedValueOnce(success(page))
    .mockResolvedValueOnce(
      success({ ...page, items: [detail(id, "Recent updated cold result")], asOfSequence: 11 }),
    );
  await using screen = await render(wrap(<RecentCompanion />));
  await expect.element(screen.getByText("Recent cold result")).toBeVisible();
  expect(mocks.history.mock.calls[0]?.[0]).toEqual({
    environmentId: hostA,
    input: {
      dispatcher: "all",
      order: "updated_time_desc",
      limit: 3,
      filter: { originConversationId: CONV_MAIN, responsibleBotId: BOT_ADA, status: "completed" },
    },
  });
  await act(() => registry.set(domain, { ...registry.get(domain), workRevision: 11 }));
  await expect.element(screen.getByText("Recent updated cold result")).toBeVisible();
  await act(() => registry.set(allowed, false));
  await expect.element(screen.getByText("Unable to load delegated Workers.")).toBeVisible();
  await expect.element(screen.getByText("Recent updated cold result")).not.toBeInTheDocument();
});

const project = ProjectId.make("proj-1");
const manualThread = ThreadId.make("ordinary-worktree");
const gitAttempt = makeWorkerAttempt(id, {
  phase: "result_committed",
  terminalOutcome: "completed",
});
const gitThread = gitAttempt.childThreadId;
function gitDetail(title: string): WorkDetailFound {
  return {
    kind: "found",
    workItem: makeWorkerItem({ workItemId: id, title, status: "completed", projectId: project }),
    currentAttempt: gitAttempt,
    latestDelivery: null,
    workerBinding: {
      bindingId: gitAttempt.bindingId,
      conversationId: null,
      botId: BOT_ADA,
      kind: "ephemeral_worker",
      generation: 1,
      projectId: project,
      threadId: gitThread,
      status: "valid",
      invalidationReason: null,
      version: EntityVersion.make(1),
      createdAt: TEST_ISO_TS,
      updatedAt: TEST_ISO_TS,
    },
  };
}
const projectInput = { projectId: project, childThreadIds: [gitThread, manualThread] };
const projectReply = (title: string): WorkBatchResponse => ({
  kind: "worktree_rows",
  items: [gitDetail(title)],
  nonWorkerThreadIds: [manualThread],
  asOfSequence: 10,
});
it("rejects mixed, out-of-scope, noncurrent or ambiguous project Worktree metadata rather than guessing", async () => {
  const signal = new AbortController().signal;
  expect(
    await readProjectWorktreeBatch(projectInput, async () => projectReply("Cold"), signal),
  ).toMatchObject({
    kind: "ready",
    items: [{ workItem: { title: "Cold" } }],
    nonWorkerThreadIds: [manualThread],
  });
  const valid = gitDetail("Cold");
  const otherProject = ProjectId.make("wrong-project");
  const wrongScope = {
    ...valid,
    workItem: { ...valid.workItem, projectId: otherProject },
    workerBinding: { ...valid.workerBinding!, projectId: otherProject },
  };
  const wrongAttempt = { ...valid, workItem: { ...valid.workItem, currentAttemptId: null } };
  const wrongThread = {
    ...valid,
    currentAttempt: { ...valid.currentAttempt!, childThreadId: ThreadId.make("unrequested") },
  };
  for (const response of [
    { kind: "worktree_rows", items: [valid], nonWorkerThreadIds: [gitThread], asOfSequence: 10 },
    {
      kind: "worktree_rows",
      items: [valid],
      nonWorkerThreadIds: [manualThread, manualThread],
      asOfSequence: 10,
    },
    { kind: "worktree_rows", items: [wrongScope], nonWorkerThreadIds: [], asOfSequence: 10 },
    { kind: "worktree_rows", items: [wrongAttempt], nonWorkerThreadIds: [], asOfSequence: 10 },
    { kind: "worktree_rows", items: [wrongThread], nonWorkerThreadIds: [], asOfSequence: 10 },
    { kind: "rows", items: [valid], asOfSequence: 10 },
  ] satisfies WorkBatchResponse[]) {
    expect(await readProjectWorktreeBatch(projectInput, async () => response, signal)).toEqual({
      kind: "error",
    });
  }
});
const worktreeWitness = Atom.make("first-ref-witness");
function GitMetadata() {
  const host = useAtomValue(primary);
  const state = useAtomValue(domain);
  const witness = useAtomValue(worktreeWitness);
  const { items, nonWorkerThreadIds, status } = useProjectWorktreeBatch(
    host,
    project,
    projectInput.childThreadIds,
    state,
    true,
    witness,
  );
  return (
    <div>
      <span>{status}</span>
      {items.map(({ workItem }) => (
        <span key={workItem.workItemId}>{workItem.title}</span>
      ))}
      {nonWorkerThreadIds.map((thread) => (
        <span key={thread}>Manual: {thread}</span>
      ))}
    </div>
  );
}
it("discards late Worktree metadata across actual ref witness, Host and verified access changes", async () => {
  const { registry, wrap } = setup();
  registry.set(worktreeWitness, "first-ref-witness");
  const delayed = Promise.withResolvers<ReturnType<typeof success<WorkBatchResponse>>>();
  mocks.batch
    .mockImplementationOnce(() => delayed.promise)
    .mockResolvedValueOnce(success(projectReply("Ref changed")))
    .mockResolvedValueOnce(success(projectReply("New Host")));
  await using screen = await render(wrap(<GitMetadata />));
  await expect.poll(() => mocks.batch.mock.calls.length).toBe(1);
  expect(mocks.batch.mock.calls[0]?.[0]).toEqual({
    environmentId: hostA,
    input: { projectId: project, childThreadIds: projectInput.childThreadIds.toSorted() },
  });
  await act(() => registry.set(worktreeWitness, "different-current-ref"));
  await expect.element(screen.getByText("Ref changed")).toBeVisible();
  await act(() => {
    delayed.resolve(success(projectReply("Stale ref")));
  });
  await expect.element(screen.getByText("Stale ref")).not.toBeInTheDocument();
  await act(() => registry.set(primary, hostB));
  await expect.element(screen.getByText("New Host")).toBeVisible();
  await act(() => registry.set(allowed, false));
  await expect.element(screen.getByText("New Host")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Manual: ordinary-worktree")).not.toBeInTheDocument();
});
it("the isolated copy's Inspect Worker action uses the actual selected copy, and neutral copies have no Worker jump", async () => {
  const { wrap } = setup();
  const inspect = vi.fn();
  const copy = {
    id: "isolated:/wt",
    kind: "isolated" as const,
    label: "Cold worker",
    branch: "feature",
    worktreePath: "/wt",
    changedFilesCount: null,
  };
  const context = (workerId: WorkItemId | undefined) => (
    <IsolatedCopyContext
      copy={{ ...copy, ...(workerId === undefined ? {} : { workerId }) }}
      onOpenCopyWorker={inspect}
      onMergeWorkspaceCopy={undefined}
      onCleanupWorkspaceCopy={undefined}
    />
  );
  await using screen = await render(wrap(context(id)));
  await userEvent.click(screen.getByRole("button", { name: "Inspect Worker" }));
  expect(inspect).toHaveBeenCalledWith(copy.id);
  await screen.rerender(wrap(context(undefined)));
  await expect
    .element(screen.getByRole("button", { name: "Inspect Worker" }))
    .not.toBeInTheDocument();
});
