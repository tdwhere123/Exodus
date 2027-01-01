import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { AuthOrchestrationReadScope, type AuthSessionState } from "@exodus/contracts/access";
import { EnvironmentId, EntityVersion, WorkItemId } from "@exodus/contracts/protocol/identity";
import type { WorkDetailResponse } from "@exodus/contracts/work";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../../render";
import { makeWorkerAttempt, makeWorkerBaseDomainState, makeWorkerItem } from "./workerTestFixtures";

const mocks = vi.hoisted(() => ({
  detailCommand: {},
  historyCommand: {},
  historyRead: vi.fn(),
  read: vi.fn(),
  thread: vi.fn(),
}));
const hostA = EnvironmentId.make("work-host-a");
const hostB = EnvironmentId.make("work-host-b");
const primary = Atom.make(hostA);
const generation = Atom.make(1);
const readGranted = Atom.make(true);
const domain = Atom.make<DomainProjectionState>(emptyDomainProjectionState);
const session = {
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
} satisfies AuthSessionState;
const verifiedSession = Atom.make<AuthSessionState | "unauthenticated" | null>(session);

vi.mock("@exodus/client-runtime/work", async (original) => ({
  ...(await original<typeof import("@exodus/client-runtime/work")>()),
  createWorkDetailQuery: () => mocks.detailCommand,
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
      useAtomValue(readGranted) && scope === AuthOrchestrationReadScope,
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
vi.mock("~/environments/threads", async (original) => ({
  ...(await original<typeof import("~/environments/threads")>()),
  useEnvironmentThread: mocks.thread,
}));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: unknown) =>
    command === mocks.detailCommand
      ? mocks.read
      : command === mocks.historyCommand
        ? mocks.historyRead
        : vi.fn(),
}));

import BackgroundWorkResourceView from "~/domains/work/background/BackgroundWorkResourceView";
import { ConnectedWorkerLayerView } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";

const id = WorkItemId.make("historical-not-in-hot-projection");
const found = (title: string, version = 2): WorkDetailResponse => ({
  kind: "found",
  workItem: makeWorkerItem({
    workItemId: id,
    title,
    goal: title,
    status: "completed",
    version: EntityVersion.make(version),
  }),
  currentAttempt: makeWorkerAttempt(id, {
    phase: "result_committed",
    terminalOutcome: "completed",
  }),
  latestDelivery: null,
  workerBinding: null,
});
const success = (value: WorkDetailResponse) => ({ _tag: "Success" as const, value });

function setup() {
  const registry = AtomRegistry.make();
  registry.set(domain, makeWorkerBaseDomainState());
  registry.set(primary, hostA);
  registry.set(verifiedSession, session);
  registry.set(generation, 1);
  registry.set(readGranted, true);
  mocks.read.mockReset();
  mocks.historyRead.mockReset();
  mocks.thread.mockReset().mockReturnValue({ status: "idle", data: Option.none() });
  return {
    registry,
    wrap: (child: React.ReactNode) => (
      <RegistryContext.Provider value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          {child}
        </GTProvider>
      </RegistryContext.Provider>
    ),
  };
}

it("mounts the real selected BackgroundWork inspector even when absent from the hot projection, and excludes other Host or session results", async () => {
  const { registry, wrap } = setup();
  const slow = Promise.withResolvers<ReturnType<typeof success>>();
  mocks.read
    .mockImplementationOnce(() => slow.promise)
    .mockResolvedValueOnce(success(found("Exact B")))
    .mockResolvedValueOnce(success(found("New session B", 3)))
    .mockResolvedValueOnce(success(found("Cold revision B", 4)))
    .mockResolvedValueOnce(success(found("Live revision B", 5)));
  await using screen = await render(
    wrap(
      <BackgroundWorkResourceView
        visible
        container="resources"
        resource={{ kind: "background-work", filter: { workItemId: id } }}
      />,
    ),
  );
  await expect.poll(() => mocks.read.mock.calls.length).toBe(1);
  expect(mocks.read.mock.calls[0]?.[0]).toEqual({
    environmentId: hostA,
    input: { workItemId: id },
  });
  expect(mocks.thread).toHaveBeenCalledWith(hostA, null);
  expect(mocks.thread.mock.calls.every(([, thread]) => thread === null)).toBe(true);
  await act(() => registry.set(primary, hostB));
  await expect.element(screen.getByText("Exact B", { exact: true }).first()).toBeVisible();
  const options = mocks.read.mock.calls[0]?.[1] as { signal: AbortSignal } | undefined;
  expect(options?.signal.aborted).toBe(true);
  await act(() => slow.resolve(success(found("Late A"))));
  expect(screen.container.textContent).not.toContain("Late A");
  await act(() => registry.set(generation, 2));
  await expect.element(screen.getByText("New session B", { exact: true }).first()).toBeVisible();
  await act(() => registry.set(domain, { ...registry.get(domain), workRevision: 1 }));
  await expect.element(screen.getByText("Cold revision B", { exact: true }).first()).toBeVisible();
  await act(() =>
    registry.set(domain, {
      ...makeWorkerBaseDomainState(),
      workItems: { [id]: makeWorkerItem({ workItemId: id, version: EntityVersion.make(4) }) },
    }),
  );
  await expect.element(screen.getByText("Live revision B", { exact: true }).first()).toBeVisible();
  expect(mocks.read.mock.calls.map(([target]) => target)).toEqual(
    [hostA, hostB, hostB, hostB, hostB].map((environmentId) => ({
      environmentId,
      input: { workItemId: id },
    })),
  );
  await act(() => registry.set(readGranted, false));
  expect(screen.container.textContent).not.toContain("Live revision B");
  await expect.element(screen.getByText("Unable to load this Worker right now.")).toBeVisible();
  expect(mocks.read).toHaveBeenCalledTimes(5);
});

it("keeps the selected Worker not-found and transport-error distinct and never reads when authorization is absent", async () => {
  const { registry, wrap } = setup();
  registry.set(readGranted, false);
  const wrongWork = WorkItemId.make("unrelated-work");
  mocks.read
    .mockResolvedValueOnce(success({ kind: "not_found" }))
    .mockResolvedValueOnce({ _tag: "Failure" })
    .mockResolvedValueOnce(
      success({
        kind: "found",
        workItem: makeWorkerItem({ workItemId: wrongWork, title: "Wrong Work" }),
        currentAttempt: makeWorkerAttempt(wrongWork),
        latestDelivery: null,
        workerBinding: null,
      }),
    );
  await using screen = await render(wrap(<ConnectedWorkerLayerView workItemId={id} />));
  expect(mocks.read).not.toHaveBeenCalled();
  await act(() => registry.set(readGranted, true));
  await expect.element(screen.getByText("This Worker is no longer available.")).toBeVisible();
  await act(() => registry.set(generation, 2));
  await expect.element(screen.getByText("Unable to load this Worker right now.")).toBeVisible();
  expect(mocks.read).toHaveBeenCalledTimes(2);
  await act(() => registry.set(generation, 3));
  await expect.poll(() => mocks.read.mock.calls.length).toBe(3);
  await expect.element(screen.getByText("Unable to load this Worker right now.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Wrong Work");
});

it("defers list details and child thread until the user selects a Worker", async () => {
  const { registry, wrap } = setup();
  const attempt = makeWorkerAttempt(id);
  registry.set(domain, {
    ...makeWorkerBaseDomainState(),
    workItems: {
      [id]: makeWorkerItem({ workItemId: id, title: "List Worker", status: "completed" }),
    },
    workAttempts: { [attempt.attemptId]: attempt },
  });
  mocks.read.mockResolvedValueOnce(success(found("Selected exact history")));
  mocks.historyRead.mockResolvedValueOnce({
    _tag: "Success",
    value: {
      kind: "page",
      items: [found("List Worker")],
      nextCursor: null,
      totalCount: 1,
      filteredCount: 1,
      completedCount: 1,
      responsibleBotIds: [makeWorkerItem({ workItemId: id }).responsibleBotId],
      asOfSequence: 1,
    },
  });
  await using screen = await render(
    wrap(
      <BackgroundWorkResourceView
        visible
        container="resources"
        resource={{ kind: "background-work", filter: {} }}
      />,
    ),
  );
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.thread).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Inspect Worker", exact: true }).click();
  await expect
    .element(screen.getByText("Selected exact history", { exact: true }).first())
    .toBeVisible();
  expect(mocks.read.mock.calls[0]?.[0]).toEqual({
    environmentId: hostA,
    input: { workItemId: id },
  });
  expect(mocks.thread).toHaveBeenCalledWith(hostA, attempt.childThreadId);
});
