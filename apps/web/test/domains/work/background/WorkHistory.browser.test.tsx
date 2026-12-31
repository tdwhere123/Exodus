import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { AuthOrchestrationReadScope, type AuthSessionState } from "@exodus/contracts/access";
import { EnvironmentId, NonNegativeInt, WorkItemId } from "@exodus/contracts/protocol/identity";
import {
  WorkHistoryCursor,
  type WorkDetailFound,
  type WorkHistoryResponse,
} from "@exodus/contracts/work";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { GTProvider } from "gt-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../render";
import {
  BOT_ADA,
  makeWorkerAttempt,
  makeWorkerBaseDomainState,
  makeWorkerItem,
} from "../worker/connected/workerTestFixtures";

const mocks = vi.hoisted(() => ({
  historyCommand: {},
  detailCommand: {},
  history: vi.fn(),
  detail: vi.fn(),
  thread: vi.fn(),
}));
const hostA = EnvironmentId.make("history-A");
const hostB = EnvironmentId.make("history-B");
const primary = Atom.make(hostA);
const generation = Atom.make(1);
const readGranted = Atom.make(true);
const domain = Atom.make<DomainProjectionState>(emptyDomainProjectionState);
const session = {
  localSubjectId: "owner",
  authenticated: true,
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
  createWorkHistoryQuery: () => mocks.historyCommand,
  createWorkDetailQuery: () => mocks.detailCommand,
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
    command === mocks.historyCommand
      ? mocks.history
      : command === mocks.detailCommand
        ? mocks.detail
        : vi.fn(),
}));
import BackgroundWorkResourceView from "~/domains/work/background/BackgroundWorkResourceView";

const hotId = WorkItemId.make("hot-completed");
const activeId = WorkItemId.make("active-running");
function hotState() {
  return {
    ...makeWorkerBaseDomainState(),
    workItems: {
      [hotId]: makeWorkerItem({
        workItemId: hotId,
        title: "Hot completed must not be used",
        status: "completed",
      }),
      [activeId]: makeWorkerItem({ workItemId: activeId, title: "Live Worker" }),
    },
    workAttempts: { [`att-${activeId}`]: makeWorkerAttempt(activeId) },
  };
}
function found(id: string, title: string): WorkDetailFound {
  const workItemId = WorkItemId.make(id);
  return {
    kind: "found",
    workItem: makeWorkerItem({ workItemId, title, goal: title, status: "completed" }),
    currentAttempt: makeWorkerAttempt(workItemId, {
      phase: "result_committed",
      terminalOutcome: "completed",
    }),
    latestDelivery: null,
    workerBinding: null,
  };
}
function page(
  items: readonly WorkDetailFound[],
  count: number,
  cursor: string | null,
  sequence = 1,
  filtered = count + 1,
  total = count + 1,
): WorkHistoryResponse {
  return {
    kind: "page",
    items,
    nextCursor: cursor === null ? null : WorkHistoryCursor.make(cursor),
    totalCount: NonNegativeInt.make(total),
    filteredCount: NonNegativeInt.make(filtered),
    completedCount: NonNegativeInt.make(count),
    responsibleBotIds: [BOT_ADA],
    asOfSequence: NonNegativeInt.make(sequence),
  };
}
const ok = (value: WorkHistoryResponse) => ({ _tag: "Success" as const, value });
function setup(state: DomainProjectionState = hotState()) {
  const registry = AtomRegistry.make();
  registry.set(domain, state);
  registry.set(primary, hostA);
  registry.set(verifiedSession, session);
  registry.set(generation, 1);
  registry.set(readGranted, true);
  mocks.history.mockReset();
  mocks.detail.mockReset();
  mocks.thread.mockReset().mockReturnValue({ status: "idle", data: Option.none() });
  return {
    registry,
    wrap: (child: ReactNode) => (
      <RegistryContext.Provider value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          {child}
        </GTProvider>
      </RegistryContext.Provider>
    ),
  };
}
const historyView = (compact?: { readonly expand: () => void }) => (
  <BackgroundWorkResourceView
    visible
    container="resources"
    resource={{ kind: "background-work", filter: {} }}
    compact={compact}
  />
);
const twenty = (name: string) =>
  Array.from({ length: 20 }, (_, index) =>
    found(`${name}-${index}`, `${name} Worker ${index + 1}`),
  );

it("keeps live work visible while the first history page loads, restarts stale cursor, and never invents counts or use hot completed records", async () => {
  const { wrap } = setup();
  const first = Promise.withResolvers<ReturnType<typeof ok>>();
  mocks.history
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValueOnce(ok({ kind: "stale_cursor" }))
    .mockResolvedValueOnce(ok(page(twenty("Fresh"), 21, "fresh_cursor", 2)))
    .mockResolvedValueOnce(ok(page([found("fresh-last", "Fresh final Worker")], 21, null, 2)))
    .mockResolvedValueOnce(ok(page([], 0, null, 2, 0, 22)));
  await using screen = await render(wrap(historyView()));
  await expect.element(screen.getByText("Live Worker", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Loading completed work…")).toBeVisible();
  expect(screen.container.querySelector('[data-slot="background-work-count"]')).toBeNull();
  expect(screen.container.textContent).not.toContain("Hot completed must not be used");
  await expect.poll(() => mocks.history.mock.calls.length).toBe(1);
  expect(mocks.history.mock.calls[0]?.[0]).toMatchObject({
    environmentId: hostA,
    input: { order: "created_asc", dispatcher: "all", limit: 20 },
  });
  await act(() => first.resolve(ok(page(twenty("Old"), 22, "old_cursor"))));
  await expect.element(screen.getByText("Old Worker 20", { exact: true })).toBeVisible();
  expect(screen.container.querySelector('[data-slot="background-work-count"]')?.textContent).toBe(
    "23 of 23",
  );
  await expect.element(screen.getByText("Showing 20 of 22 completed")).toBeVisible();
  await screen.getByRole("button", { name: "Load more completed work" }).click();
  await expect.element(screen.getByText("Fresh Worker 20", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Old Worker 20");
  expect(mocks.history.mock.calls[1]?.[0].input.cursor).toBe("old_cursor");
  expect(mocks.history.mock.calls[2]?.[0].input).not.toHaveProperty("cursor");
  await screen.getByRole("button", { name: "Load more completed work" }).click();
  await expect.element(screen.getByText("Fresh final Worker", { exact: true })).toBeVisible();
  expect(screen.container.querySelector('[data-slot="background-work-count"]')?.textContent).toBe(
    "22 of 22",
  );
  expect(
    screen.container.querySelectorAll(
      '[data-section="completed"] [data-slot="background-work-row"]',
    ),
  ).toHaveLength(21);
  expect(screen.container.textContent).not.toContain("Load more completed work");
  await screen.getByRole("button", { name: "Automation", exact: true }).click();
  await expect.element(screen.getByText("No matching background work")).toBeVisible();
  expect(mocks.history.mock.calls[4]?.[0].input).toMatchObject({
    dispatcher: "automation",
    order: "created_asc",
  });
  expect(mocks.history.mock.calls[4]?.[0].input).not.toHaveProperty("cursor");
  expect(mocks.detail).not.toHaveBeenCalled();
  expect(mocks.thread).not.toHaveBeenCalled();
});

it("drops old pages when the actual Host, session, authorization or Work revision changes and ignores late results", async () => {
  const { registry, wrap } = setup(makeWorkerBaseDomainState());
  const slow = Promise.withResolvers<ReturnType<typeof ok>>();
  mocks.history
    .mockImplementationOnce(() => slow.promise)
    .mockResolvedValueOnce(ok(page([found("b1", "Exact history B")], 1, null, 1, 1, 1)))
    .mockResolvedValueOnce(ok(page([found("b2", "New session B")], 1, null, 2, 1, 1)))
    .mockResolvedValueOnce(ok(page([found("b-cold", "Cold revised history B")], 1, null, 3, 1, 1)))
    .mockResolvedValueOnce(ok(page([found("b3", "Revised history B")], 1, null, 4, 1, 1)));
  await using screen = await render(wrap(historyView()));
  await expect.poll(() => mocks.history.mock.calls.length).toBe(1);
  await act(() => registry.set(primary, hostB));
  await expect.element(screen.getByText("Exact history B", { exact: true })).toBeVisible();
  expect(
    (mocks.history.mock.calls[0]?.[1] as { signal: AbortSignal } | undefined)?.signal.aborted,
  ).toBe(true);
  await act(() =>
    slow.resolve(ok(page([found("a-late", "Late unauthorized A")], 1, null, 1, 1, 1))),
  );
  expect(screen.container.textContent).not.toContain("Late unauthorized A");
  await act(() => registry.set(generation, 2));
  await expect.element(screen.getByText("New session B", { exact: true })).toBeVisible();
  await act(() => registry.set(domain, { ...registry.get(domain), workRevision: 1 }));
  await expect.element(screen.getByText("Cold revised history B", { exact: true })).toBeVisible();
  await act(() => registry.set(domain, hotState()));
  await expect.element(screen.getByText("Revised history B", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Hot completed must not be used");
  expect(mocks.history.mock.calls.map(([target]) => target.environmentId)).toEqual([
    hostA,
    hostB,
    hostB,
    hostB,
    hostB,
  ]);
  await act(() => registry.set(readGranted, false));
  await expect.element(screen.getByText("Unable to load completed work.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Revised history B");
  expect(screen.container.querySelector('[data-slot="background-work-count"]')).toBeNull();
  expect(mocks.history).toHaveBeenCalledTimes(5);
});

it("shows only the three server-ordered recent completed items in compact mode and the real total", async () => {
  const { wrap } = setup(makeWorkerBaseDomainState());
  const compact = { expand: vi.fn() };
  mocks.history.mockResolvedValueOnce(
    ok(
      page(
        [
          found("recent-3", "Recent third"),
          found("recent-2", "Recent second"),
          found("recent-1", "Recent first"),
        ],
        8,
        "recent_cursor",
        1,
        8,
        8,
      ),
    ),
  );
  await using screen = await render(wrap(historyView(compact)));
  await expect.element(screen.getByText("Recent completed")).toBeVisible();
  expect(mocks.history.mock.calls[0]?.[0]).toMatchObject({
    environmentId: hostA,
    input: { order: "updated_desc", limit: 3 },
  });
  expect(
    [...screen.container.querySelectorAll('[data-slot="background-work-widget-title"]')].map(
      (row) => row.textContent,
    ),
  ).toEqual(["Recent third", "Recent second", "Recent first"]);
  await expect.element(screen.getByText("Showing 3 of 8 completed")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Load more completed work");
  expect(mocks.detail).not.toHaveBeenCalled();
  expect(mocks.thread).not.toHaveBeenCalled();
});
