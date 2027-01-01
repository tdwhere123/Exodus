import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { AuthOrchestrationReadScope, type AuthSessionState } from "@exodus/contracts/access";
import {
  ConversationId,
  EnvironmentId,
  NonNegativeInt,
  Revision,
  SourceId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  WorkHistoryCursor,
  type WorkDetailFound,
  type WorkHistoryResponse,
} from "@exodus/contracts/work";
import { Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../render";
import {
  BOT_ADA,
  BIND_MAIN,
  BOT_LIN,
  CONV_MAIN,
  makeWorkerAttempt,
  makeWorkerItem,
} from "../domains/work/worker/connected/workerTestFixtures";

const mocks = vi.hoisted(() => ({ command: {}, history: vi.fn() }));
const host = EnvironmentId.make("mobile-artifact-host");
const generation = Atom.make(1);
const readGranted = Atom.make(true);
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
  createWorkHistoryQuery: () => mocks.command,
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
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: unknown) => (command === mocks.command ? mocks.history : vi.fn()),
}));

import { useMobileArtifactHistory } from "~/mobile/conversation/mobileArtifactHistory";
import { projectMobileArtifacts } from "~/mobile/mobileProjections";
import type { MobileWorkspaceViewData } from "~/mobile/mobileState";
import { MobileArtifactSheet } from "~/mobile/screens/MobileArtifactSheet";

const live = makeWorkerItem({
  workItemId: WorkItemId.make("current-work"),
  goal: "Current result",
  result: { sourceId: SourceId.make("live-source"), revision: Revision.make(1) },
});
const notLoaded = makeWorkerItem({
  workItemId: WorkItemId.make("unpaged-terminal"),
  goal: "Do not show unpaged hot history",
  status: "completed",
  result: { sourceId: SourceId.make("not-loaded"), revision: Revision.make(1) },
});
const state = {
  ...emptyDomainProjectionState,
  workItems: { [live.workItemId]: live, [notLoaded.workItemId]: notLoaded },
};
function found(id: string, hasArtifact: boolean, conversationId = CONV_MAIN): WorkDetailFound {
  const workItemId = WorkItemId.make(id);
  const workItem = makeWorkerItem({ workItemId, goal: id, status: "completed" });
  return {
    kind: "found",
    workItem: {
      ...workItem,
      origin: {
        conversationId,
        bindingId: BIND_MAIN,
        messageId: null,
        initiator: { kind: "bot", botId: BOT_LIN },
        audience: { kind: "bot_private", botId: BOT_ADA },
      },
      result: hasArtifact
        ? { sourceId: SourceId.make(`source-${id}`), revision: Revision.make(2) }
        : null,
    },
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
  cursor: string | null,
  count = 21,
): WorkHistoryResponse {
  return {
    kind: "page",
    items,
    nextCursor: cursor === null ? null : WorkHistoryCursor.make(cursor),
    totalCount: NonNegativeInt.make(100),
    filteredCount: NonNegativeInt.make(count),
    completedCount: NonNegativeInt.make(count),
    responsibleBotIds: [BOT_ADA],
    asOfSequence: NonNegativeInt.make(1),
  };
}
const ok = (value: WorkHistoryResponse) => ({ _tag: "Success" as const, value });

function Harness({
  visible,
  conversationId,
}: {
  visible: boolean;
  conversationId: ConversationId;
}) {
  const history = useMobileArtifactHistory({
    environmentId: host,
    conversationId,
    visible,
    ready: true,
    failed: false,
    state,
  });
  const artifacts = projectMobileArtifacts({
    conversationId,
    turnItems: [],
    richViews: [],
    workItems: history.workItems,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const data: MobileWorkspaceViewData = {
    workspaceName: "Test",
    userDisplayName: "Test",
    userInitials: "T",
    hostConnectionState: "connected",
    hostStatusLabel: "Connected",
    activeProjectName: null,
    projectCount: 0,
    appVersion: "test",
    themeLabel: "Test",
    defaultModelLabel: "Test",
    reasoningEffort: null,
    automationRuleCount: 0,
    activeMonitoringCount: 0,
    bots: [],
    rooms: [],
    pendingCards: [],
    runningTasks: [],
    activityEntries: [],
    timelineItems: [],
    models: [],
    artifacts,
    artifactHistory: history.view,
    diffFiles: [],
    monitoringSources: [],
    workspaceWatchers: [],
    environmentId: host,
  };
  if (!visible) return null;
  return (
    <MobileArtifactSheet
      data={data}
      targetName="Test"
      activeArtifact={artifacts.find((item) => item.id === selected) ?? artifacts[0] ?? null}
      composerDraft=""
      onSelectArtifact={setSelected}
      onOpenArtifactDiff={() => {}}
      onCloseOverlay={() => {}}
      onChangeDraft={() => {}}
      onSendMessage={() => {}}
    />
  );
}
function setup() {
  const registry = AtomRegistry.make();
  registry.set(generation, 1);
  registry.set(readGranted, true);
  registry.set(verifiedSession, session);
  mocks.history.mockReset();
  return {
    registry,
    wrap: (node: ReactNode) => (
      <RegistryContext.Provider value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          {node}
        </GTProvider>
      </RegistryContext.Provider>
    ),
  };
}

it("reads only open conversation pages and displays actual loaded artifacts, not completed Work totals", async () => {
  const { registry, wrap } = setup();
  const first = Promise.withResolvers<ReturnType<typeof ok>>();
  mocks.history
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValueOnce(ok(page([found("Last result", true)], null)));
  await using screen = await render(wrap(<Harness visible={false} conversationId={CONV_MAIN} />));
  expect(mocks.history).not.toHaveBeenCalled();
  await screen.rerender(wrap(<Harness visible conversationId={CONV_MAIN} />));
  await expect.element(screen.getByText("Loaded 1 artifacts", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Loading work results…")).toBeVisible();
  await expect.poll(() => mocks.history.mock.calls.length).toBe(1);
  expect(mocks.history.mock.calls[0]?.[0]).toMatchObject({
    environmentId: host,
    input: {
      filter: { originConversationId: CONV_MAIN },
      dispatcher: "all",
      order: "updated_desc",
      limit: 20,
    },
  });
  await act(() =>
    first.resolve(
      ok(
        page(
          Array.from({ length: 20 }, (_, i) => found(`Result ${i}`, i === 0)),
          "next",
        ),
      ),
    ),
  );
  await expect.element(screen.getByText("Loaded 2 artifacts", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Do not show unpaged hot history");
  await screen.getByRole("button", { name: "Load more work results" }).click();
  await expect.element(screen.getByText("Loaded 3 artifacts", { exact: true })).toBeVisible();
  expect(mocks.history.mock.calls[1]?.[0].input.cursor).toBe("next");
  await screen.getByRole("button", { name: "Last result", exact: true }).click();
  expect(screen.container.querySelector("[data-source-id]")?.getAttribute("data-source-id")).toBe(
    "source-Last result",
  );
  expect(
    screen.container.querySelector("[data-source-revision]")?.getAttribute("data-source-revision"),
  ).toBe("2");
  await act(() => registry.set(readGranted, false));
  await expect.element(screen.getByText("Loaded 0 artifacts", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Current result");
  expect(screen.container.textContent).not.toContain("Last result");
});

it("discards the old conversation page when the selected conversation changes before it arrives", async () => {
  const { wrap } = setup();
  const old = Promise.withResolvers<ReturnType<typeof ok>>();
  const other = ConversationId.make("other-mobile-conversation");
  mocks.history
    .mockImplementationOnce(() => old.promise)
    .mockResolvedValueOnce(ok(page([found("Other result", true, other)], null, 1)));
  await using screen = await render(wrap(<Harness visible conversationId={CONV_MAIN} />));
  await expect.poll(() => mocks.history.mock.calls.length).toBe(1);
  await screen.rerender(wrap(<Harness visible conversationId={other} />));
  await expect
    .element(screen.getByRole("button", { name: "Other result", exact: true }))
    .toBeVisible();
  await act(() => old.resolve(ok(page([found("Old result", true)], null, 1))));
  expect(screen.container.textContent).not.toContain("Old result");
  expect(screen.container.textContent).not.toContain("Current result");
  expect(mocks.history.mock.calls[1]?.[0].input.filter.originConversationId).toBe(other);
});
