import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { AuthOrchestrationReadScope, type AuthSessionState } from "@exodus/contracts/access";
import {
  DeliveryId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  WorkDeliveryHistoryCursor,
  type WorkDeliveryHistoryResponse,
  type WorkDeliveryHistoryRow,
} from "@exodus/contracts/work";
import { Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../render";
import {
  BOT_ADA,
  CONV_MAIN,
  makeWorkerBaseDomainState,
  makeWorkerDelivery,
  makeWorkerItem,
} from "../worker/connected/workerTestFixtures";

const mocks = vi.hoisted(() => ({ command: {}, read: vi.fn() }));
const host = EnvironmentId.make("delivery-host");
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
  createWorkDeliveryHistoryQuery: () => mocks.command,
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
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({ status: "ready", state: useAtomValue(domain), error: null }),
}));
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: unknown) => (command === mocks.command ? mocks.read : vi.fn()),
}));
import { ActivityFeedWithHistory } from "~/domains/work/activity/history/ActivityFeedWithHistory";
import { projectActivityFeed } from "~/domains/work/activity/activityProjection";
import { MobileInboxScreen } from "~/mobile/screens/MobileInboxScreen";
import type { MobileInboxCategory, MobileWorkspaceViewData } from "~/mobile/mobileState";

const workItemId = WorkItemId.make("same-work");
const delivery = makeWorkerDelivery(workItemId);
const row = (id: DeliveryId, title: string): WorkDeliveryHistoryRow => ({
  deliveryId: id,
  workItemId,
  responsibleBotId: BOT_ADA,
  projectId: null,
  originConversationId: null,
  targetConversationId: CONV_MAIN,
  title: title as WorkDeliveryHistoryRow["title"],
  goal: title as WorkDeliveryHistoryRow["goal"],
  kind: "result_published",
  publishedAt: IsoDateTime.make("2026-12-31T10:00:00.000Z"),
});
const page = (
  items: readonly WorkDeliveryHistoryRow[],
  cursor?: string,
): WorkDeliveryHistoryResponse => ({
  kind: "page",
  items,
  nextCursor: cursor ? WorkDeliveryHistoryCursor.make(cursor) : null,
  asOfSequence: NonNegativeInt.make(1),
});
const ok = (value: WorkDeliveryHistoryResponse) => ({ _tag: "Success" as const, value });
function ActivityHistoryHarness({
  onOpen,
}: {
  readonly onOpen: (target: unknown, context: unknown) => void;
}) {
  const domainState = useAtomValue(domain);
  const filter = { botId: BOT_ADA };
  return (
    <ActivityFeedWithHistory
      environmentId={host}
      filter={filter}
      domainReady
      domainState={domainState}
      projection={projectActivityFeed({ domainState, filter, locale: "en" })}
      onInspectTarget={onOpen}
      status="ready"
    />
  );
}

function setup() {
  const registry = AtomRegistry.make();
  registry.set(domain, {
    ...makeWorkerBaseDomainState(),
    workItems: {
      [workItemId]: makeWorkerItem({ workItemId, status: "completed", title: "Current receipt" }),
    },
    workDeliveries: { [delivery.deliveryId]: delivery },
  });
  registry.set(verifiedSession, session);
  registry.set(generation, 1);
  registry.set(readGranted, true);
  mocks.read.mockReset();
  const onOpen = vi.fn();
  const ui = (
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <ActivityHistoryHarness onOpen={onOpen} />
      </GTProvider>
    </RegistryContext.Provider>
  );
  return { registry, ui, onOpen };
}

it("shows exact distinct cold receipts, skips live duplicates, loads a scoped page and opens exact Work detail", async () => {
  const { ui, onOpen } = setup();
  mocks.read
    .mockResolvedValueOnce(
      ok(
        page(
          [
            row(delivery.deliveryId, "Already live receipt"),
            row(DeliveryId.make("z-cold"), "Older receipt"),
          ],
          "next_cursor",
        ),
      ),
    )
    .mockResolvedValueOnce(ok(page([row(DeliveryId.make("zz-cold"), "Another receipt")])));
  await using screen = await render(ui);
  await expect.element(screen.getByText("Older receipt", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Already live receipt");
  expect(mocks.read.mock.calls[0]?.[0]).toEqual({
    environmentId: host,
    input: { botId: BOT_ADA, limit: 50 },
  });
  const older = [...screen.container.querySelectorAll('[data-entry-kind="work_delivery"]')].find(
    (element) =>
      element.querySelector('[data-slot="activity-row-title"]')?.textContent === "Older receipt",
  );
  expect(older?.getAttribute("data-alert-intensity")).toBe("silent");
  const inspect = [...(older?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Inspect",
  );
  expect(inspect).toBeDefined();
  await act(() => inspect!.click());
  expect(onOpen).toHaveBeenCalledWith(
    { kind: "background-work", filter: { workItemId } },
    expect.objectContaining({ title: "Older receipt" }),
  );
  const openChat = [...(older?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Open chat",
  );
  expect(openChat).toBeDefined();
  await act(() => openChat!.click());
  expect(onOpen).toHaveBeenCalledWith(
    { kind: "conversation", conversationId: CONV_MAIN, presentation: "timeline" },
    expect.objectContaining({ title: "Older receipt" }),
  );
  await expect.element(screen.getByText("Current receipt", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Load more work activity" }).click();
  await expect.element(screen.getByText("Another receipt", { exact: true })).toBeVisible();
  expect(mocks.read.mock.calls[1]?.[0]).toEqual({
    environmentId: host,
    input: { botId: BOT_ADA, limit: 50, cursor: "next_cursor" },
  });
  expect(screen.container.querySelectorAll('[data-entry-kind="work_delivery"]')).toHaveLength(3);
});

it("clears historical data and ignores an in-flight response after authorization changes", async () => {
  const { registry, ui } = setup();
  const pending = Promise.withResolvers<ReturnType<typeof ok>>();
  mocks.read
    .mockResolvedValueOnce(
      ok(page([row(DeliveryId.make("first"), "History before revoke")], "next_cursor")),
    )
    .mockImplementationOnce(() => pending.promise);
  await using screen = await render(ui);
  await expect.element(screen.getByText("History before revoke", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Load more work activity" }).click();
  await expect.poll(() => mocks.read.mock.calls.length).toBe(2);
  await act(() => registry.set(readGranted, false));
  await act(() => pending.resolve(ok(page([row(DeliveryId.make("second"), "Late response")]))));
  expect(screen.container.querySelector('[data-slot="work-delivery-history"]')).toBeNull();
  expect(screen.container.textContent).not.toContain("History before revoke");
  expect(screen.container.textContent).not.toContain("Late response");
  expect(mocks.read.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
});

it("invalidates cold pages on a Work revision even when the live projection maps are unchanged", async () => {
  const { registry, ui } = setup();
  mocks.read
    .mockResolvedValueOnce(ok(page([row(DeliveryId.make("before"), "Before revision")])))
    .mockResolvedValueOnce(ok(page([row(DeliveryId.make("after"), "After revision")])));
  await using screen = await render(ui);
  await expect.element(screen.getByText("Before revision", { exact: true })).toBeVisible();
  await act(() => registry.set(domain, { ...registry.get(domain), workRevision: 2 }));
  await expect.element(screen.getByText("After revision", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Before revision");
  expect(mocks.read.mock.calls[1]?.[0]).toEqual({
    environmentId: host,
    input: { botId: BOT_ADA, limit: 50 },
  });
});

function mobileHistoryUi(
  registry: ReturnType<typeof AtomRegistry.make>,
  input: {
    readonly category?: MobileInboxCategory;
    readonly visible?: boolean;
    readonly environmentId?: EnvironmentId;
  },
) {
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
    activityEntries: [
      {
        id: `work-delivery:${delivery.deliveryId}`,
        summary: "Current receipt",
        sourceLabel: "Bot",
        timestampLabel: "10:00",
      },
    ],
    timelineItems: [],
    models: [],
    artifacts: [],
    diffFiles: [],
    monitoringSources: [],
    workspaceWatchers: [],
    environmentId: input.environmentId ?? host,
  };
  const wrap = (child: ReactNode) => (
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        {child}
      </GTProvider>
    </RegistryContext.Provider>
  );
  return wrap(
    <MobileInboxScreen
      data={data}
      historyVisible={input.visible ?? true}
      activeBot={null}
      category={input.category ?? "all"}
      expandedDeckIds={{}}
      viewMode="timeline"
      onSelectTab={() => {}}
      onSelectCategory={() => {}}
      onStepCategory={() => {}}
      onOpenMenu={() => {}}
      onOpenBotChat={() => {}}
      onOpenDiff={() => {}}
      onApprovePending={() => {}}
      onToggleDeck={() => {}}
    />,
  );
}

it("mobile opens only visible general inbox history, deduplicates displayed live receipts rather than hot rows, and keeps older metadata separate", async () => {
  const { registry } = setup();
  const hiddenHot = DeliveryId.make("z-hot-but-not-shown");
  const live = registry.get(domain);
  registry.set(domain, {
    ...live,
    workDeliveries: { ...live.workDeliveries, [hiddenHot]: { ...delivery, deliveryId: hiddenHot } },
  });
  mocks.read
    .mockResolvedValueOnce(
      ok(
        page(
          [
            row(delivery.deliveryId, "Duplicate already visible in live timeline"),
            row(hiddenHot, "Hot but not displayed"),
          ],
          "mobile_cursor",
        ),
      ),
    )
    .mockResolvedValueOnce(
      ok(
        page([
          {
            ...row(DeliveryId.make("zz-old"), "Older mobile receipt"),
            publishedAt: IsoDateTime.make("0000-invalid-legacy-time"),
          },
        ]),
      ),
    );
  await using screen = await render(mobileHistoryUi(registry, { visible: false }));
  expect(mocks.read).not.toHaveBeenCalled();
  await screen.rerender(mobileHistoryUi(registry, { category: "mail" }));
  expect(mocks.read).not.toHaveBeenCalled();
  await screen.rerender(mobileHistoryUi(registry, { category: "all" }));
  await expect.element(screen.getByText("Hot but not displayed", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Duplicate already visible");
  expect(screen.container.querySelectorAll("[data-work-delivery-id]")).toHaveLength(1);
  expect(mocks.read.mock.calls[0]?.[0]).toEqual({ environmentId: host, input: { limit: 50 } });
  await screen.getByRole("button", { name: "Load more work activity" }).click();
  await expect.element(screen.getByText("Older mobile receipt", { exact: true })).toBeVisible();
  expect(screen.container.querySelectorAll("[data-work-delivery-id]")).toHaveLength(2);
  expect(mocks.read.mock.calls[1]?.[0]).toEqual({
    environmentId: host,
    input: { limit: 50, cursor: "mobile_cursor" },
  });
  const older = screen.container.querySelector('[data-work-delivery-id="zz-old"]');
  expect(older?.getAttribute("data-work-item-id")).toBe(workItemId);
  expect(older?.tagName).toBe("ARTICLE");
  expect(older?.textContent).toContain("0000-invalid-legacy-time");
  expect(older?.querySelector("button")).toBeNull();
});

it("mobile rejects an old Host history response and removes cold rows on permission revocation", async () => {
  const { registry } = setup();
  const pending = Promise.withResolvers<ReturnType<typeof ok>>();
  const otherHost = EnvironmentId.make("other-mobile-host");
  mocks.read
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce(
      ok(page([row(DeliveryId.make("new-host-receipt"), "Selected mobile Host only")])),
    );
  await using screen = await render(mobileHistoryUi(registry, {}));
  await expect.poll(() => mocks.read.mock.calls.length).toBe(1);
  await screen.rerender(
    mobileHistoryUi(registry, { environmentId: otherHost, category: "archive" }),
  );
  await expect
    .element(screen.getByText("Selected mobile Host only", { exact: true }))
    .toBeVisible();
  expect(mocks.read.mock.calls[1]?.[0].environmentId).toBe(otherHost);
  await act(() =>
    pending.resolve(ok(page([row(DeliveryId.make("old-host-receipt"), "Forbidden old Host")]))),
  );
  expect(screen.container.textContent).not.toContain("Forbidden old Host");
  expect(mocks.read.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  await act(() => registry.set(readGranted, false));
  expect(screen.container.querySelector("[data-work-delivery-id]")).toBeNull();
  expect(screen.container.textContent).not.toContain("Selected mobile Host only");
});
