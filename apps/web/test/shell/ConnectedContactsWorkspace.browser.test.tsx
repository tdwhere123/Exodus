import "~/index.css";
import { RegistryContext } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  ObservationSubscription,
  ObservationEvent,
  ObservationDelivery,
} from "@exodus/contracts/observation";
import type { ResourceRefOf } from "@exodus/contracts/protocol/resource-ref";
import { Atom, AsyncResult, AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  EntityVersion,
  EnvironmentId,
  ObservationEventId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  readConversationSearchFocusRequest,
  requestConversationSearchFocus,
  subscribeConversationSearch,
} from "~/domains/conversation/history/historyNavigation";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { ObservationFocusedView } from "~/domains/environment/observation/observationFocus";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { connectionAtomRuntime } from "~/connection/runtime";
import { exodusStreams } from "~/environments/exodus";
import {
  observationFocusReceipts,
  openWithVerifiedObservationFocus,
} from "~/environments/observationFocusReceipts";
import type { ContactsViewProps } from "~/domains/relations/contacts/ContactsView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { useAttentionController } from "~/domains/work/attention/useAttentionController";
import { CompactNavigation } from "~/shell/CompactNavigation";
import { ConnectedContactsWorkspace } from "~/shell/ConnectedContactsWorkspace";
import { WorkspaceContactActions } from "~/shell/workspace/WorkspaceCreationDialogs";
import { openWorkspaceInboxTarget } from "~/shell/workspace/useExodusWorkspaceActions";
import { createSpaceStore, defaultSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import {
  domainWithGrant,
  domainWithRunningAndPublishedWork,
  emptyObservation,
  grantRequest,
} from "../domains/work/attention/attentionFixtures";
import { act, render } from "../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const environmentId = EnvironmentId.make("directory");
const source = vi.hoisted(() => ({ resolve: vi.fn(), connectedArchiveOwner: false }));
vi.mock("@exodus/client-runtime/transport/rpc", async (original) => {
  const actual = await original<typeof import("@exodus/client-runtime/transport/rpc")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const generations = Atom.family((_id: string) => Atom.make(7));
  const connections = Atom.family((id: string) =>
    Atom.make(AsyncResult.success([{ phase: "connected" }, Option.some({ id })] as const)),
  );
  return {
    ...actual,
    environmentSessionGenerationAtom: (_runtime: unknown, id: string) => generations(id),
    environmentConnectionAtom: (_runtime: unknown, id: string) => connections(id),
  };
});
vi.mock("@exodus/client-runtime/observation", async (original) => {
  const actual = await original<typeof import("@exodus/client-runtime/observation")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const unarchived = Atom.make(
    AsyncResult.success({
      kind: "visible" as const,
      entries: [],
      nextCursor: null,
      unverified: new Set(),
    }),
  );
  return {
    ...actual,
    createInboxArchiveQueries: (
      runtime: Parameters<typeof actual.createInboxArchiveQueries>[0],
    ) => ({ ...actual.createInboxArchiveQueries(runtime), archiveList: () => unarchived }),
  };
});
vi.mock("~/environments/primaryEnvironment", async (original) => {
  const actual = await original<typeof import("~/environments/primaryEnvironment")>();
  const { Atom } = await import("effect/reactivity");
  return { ...actual, primaryEnvironmentIdAtom: Atom.make("directory") };
});
vi.mock("~/rpc/atomHooks", async (original) => {
  const actual = await original<typeof import("~/rpc/atomHooks")>();
  return {
    ...actual,
    useAtomCommand: (command: { label: string }) =>
      command.label === "environment-data:exodus:resource-ref-open" ? source.resolve : vi.fn(),
  };
});
vi.mock("~/environments/access", async (original) => {
  const actual = await original<typeof import("~/environments/access")>();
  const { AuthOrchestrationOperateScope } = await import("@exodus/contracts/access");
  return {
    ...actual,
    useEnvironmentScope: (...args: Parameters<typeof actual.useEnvironmentScope>) => {
      const granted = actual.useEnvironmentScope(...args);
      return (
        granted ||
        (source.connectedArchiveOwner &&
          args[0] === "directory" &&
          args[1] === AuthOrchestrationOperateScope)
      );
    },
  };
});
vi.mock("~/environments/environments", async (original) => {
  const actual = await original<typeof import("~/environments/environments")>();
  const { Atom } = await import("effect/reactivity");
  const { useAtomValue } = await import("@effect/atom-react");
  const { primaryEnvironmentIdAtom: primary } = await import("~/environments/primaryEnvironment");
  const absentPresentation = Atom.make(null);
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationAtom: () => absentPresentation,
    },
    usePrimaryEnvironmentId: () => useAtomValue(primary),
    // Only the exact-source journey models an archive-capable, connected local owner.
    useEnvironment: (id: string) =>
      source.connectedArchiveOwner && id === "directory"
        ? { connection: { phase: "connected" } }
        : undefined,
  };
});
vi.mock(import("~/domains/work/attention/useAttentionController"));
vi.mock("~/domains/relations/bot-config/ConnectedBotConfigModal", () => ({
  ConnectedBotConfigModal: () => null,
}));
vi.mock("~/shell/workspace/WorkspaceBotAutomations", () => ({
  WorkspaceBotAutomations: () => null,
}));
vi.mock("~/shell/workspace/WorkspaceCreationDialogs", async () => ({
  WorkspaceContactActions: (await import("react")).createContext(null),
  WorkspaceCreationDialogs: () => null,
}));
vi.mock("~/shell/workspace/useExodusWorkspaceActions", () => ({
  focusWorkspaceConversation: vi.fn(),
  openWorkspaceInboxTarget: vi.fn(),
}));
vi.mock("~/shell/workspace/workspaceViewPool", () => ({ openWorkspaceResource: vi.fn() }));
vi.mock("~/domains/relations/contacts/ContactsView", () => ({
  default: function Contacts({ collapsed = false, onRevealSearch }: ContactsViewProps) {
    const [initialRequest] = useState(readConversationSearchFocusRequest);
    const request = useSyncExternalStore(
      subscribeConversationSearch,
      readConversationSearchFocusRequest,
    );
    return (
      <ContactsRail
        bots={[]}
        rooms={[]}
        mainBotId={null}
        collapsed={collapsed}
        searchFocusRequest={request - initialRequest}
        {...(onRevealSearch && { onRevealSearch })}
        onSelectBot={vi.fn()}
        onSelectRoom={vi.fn()}
      />
    );
  },
}));

function Directory({ expanded = true }: { readonly expanded?: boolean }) {
  const [drawer, setDrawer] = useState(expanded);
  const [open, setOpen] = useState(false);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" style={{ display: "flex", width: drawer ? 248 : 54, height: 570 }}>
        <WorkspaceContactActions
          value={{
            onCreate: vi.fn(),
            onOpenBotCompanion: vi.fn(),
            onOpenRoomCompanion: vi.fn(),
            onOpenRoomConfig: vi.fn(),
            inbox: { open, onOpenChange: setOpen },
          }}
        >
          <CompactNavigation
            value={{
              hideRail: false,
              open: drawer,
              show: () => setDrawer(true),
              close: () => setDrawer(false),
              toggle: () => setDrawer(!drawer),
            }}
          >
            <ConnectedContactsWorkspace
              resource={{ kind: "contacts" }}
              container="navigation"
              visible
            />
          </CompactNavigation>
        </WorkspaceContactActions>
      </div>
    </GTProvider>
  );
}

const listeners = new Set<() => void>();
let snapshot: ReturnType<typeof useAttentionController>;
vi.mocked(useAttentionController).mockImplementation(function useAttentionSnapshot() {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => {
        listeners.delete(listen);
      };
    },
    () => snapshot,
  );
});

function project(pending: boolean, dispatch = vi.fn(async () => true)) {
  const projection = projectAttention({
    domainState: {
      ...domainWithRunningAndPublishedWork,
      ...(pending && { projectGrantRequests: domainWithGrant.projectGrantRequests }),
    },
    observationState: emptyObservation,
  });
  snapshot = {
    environmentId,
    projection,
    status: "ready",
    dispatch,
  };
  for (const listen of listeners) listen();
  return projection;
}

it("gives expanded search the entire toolbar and counts only pending decisions", async () => {
  project(true);
  await using screen = await render(<Directory />, { router: false });
  const inbox = screen.getByRole("button", { name: "Inbox, 1 waiting for you" });
  const search = screen.getByRole("button", { name: "Search neighbors, rooms, and conversations" });
  const trigger = inbox.element();
  expect(trigger.querySelector("sup")?.textContent).toBe("1");
  expect(trigger.getBoundingClientRect().top).toBe(search.element().getBoundingClientRect().top);
  await search.click();
  await expect.element(screen.getByRole("searchbox")).toHaveFocus();
  expect(trigger.checkVisibility()).toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.element(inbox).toBeVisible();
  await inbox.click();
  await expect.element(screen.getByRole("button", { name: "Close inbox" })).toHaveFocus();
  await act(requestConversationSearchFocus);
  await expect.element(screen.getByRole("searchbox")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await act(() => {
    project(false);
  });
  expect(screen.container.querySelector('[data-slot="navigation-inbox-toggle"] sup')).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Inbox", exact: true })).toBeVisible();
});

it("opens details from the portrait rail and waits for the authoritative decision update", async () => {
  const receipt = Promise.withResolvers<boolean>();
  const dispatch = vi.fn(() => receipt.promise);
  const projection = project(true, dispatch);
  await using screen = await render(<Directory expanded={false} />, { router: false });
  await screen.getByRole("button", { name: "Inbox, 1 waiting for you" }).click();
  const row = projection.card.pendingItems[0]!;
  const message = screen.getByRole("button", { name: "View approval", exact: true });
  expect(screen.container.querySelector("[data-inbox-pending-summary]")?.textContent).toBe(
    row.summary,
  );
  await message.click();
  const details = page.getByRole("dialog", { name: row.summary });
  await expect.element(details).toBeVisible();
  expect(details.element().textContent).toContain("Project " + grantRequest.projectId);
  expect(dispatch).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(details, { timeout: 2000 }).not.toBeInTheDocument();
  await expect.element(message, { timeout: 2000 }).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();

  await message.click();
  const approve = details.getByRole("button", { name: "Approve", exact: true });
  await approve.click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      channel: "exodus",
      envelope: expect.objectContaining({
        command: "access.approveProjectGrantRequest",
        payload: { requestId: grantRequest.requestId, expectedVersion: grantRequest.version },
      }),
    }),
  );
  await expect.element(approve).toBeDisabled();
  await act(() => receipt.resolve(true));
  await expect.element(message).toBeVisible();
  await expect.element(approve).toBeDisabled();
  await act(() => {
    project(false, dispatch);
  });
  await expect.element(message).not.toBeInTheDocument();
  screen.getByRole("button", { name: "View all activity" }).element().focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: "Inbox", exact: true })).toHaveFocus();
});

it("keeps the inbox open on failed navigation and closes the drawer after opening a source", async () => {
  const projection = project(true);
  vi.mocked(openWorkspaceInboxTarget).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await using screen = await render(<Directory />, { router: false });
  await screen.getByRole("button", { name: "Inbox, 1 waiting for you" }).click();
  const row = projection.card.pendingItems[0]!;
  await screen.getByRole("button", { name: "View approval", exact: true }).click();
  const source = page.getByRole("button", { name: "Go to source" });
  await source.click();
  expect(openWorkspaceInboxTarget).toHaveBeenCalledWith(row.item.target, defaultSpaceStore);
  await expect.element(source).toBeVisible();
  await source.click();
  await expect.element(screen.getByRole("navigation")).toHaveAttribute("data-collapsed", "true");
  await expect
    .element(screen.getByRole("button", { name: "Inbox, 1 waiting for you" }))
    .toBeVisible();
});

const decodeObservationSubscription = Schema.decodeSync(ObservationSubscription);
const decodeObservationEvent = Schema.decodeSync(ObservationEvent);
const decodeObservationDelivery = Schema.decodeSync(ObservationDelivery);
const received = "2026-12-14T03:56:00.000Z";
const newer = "2026-12-14T03:57:00.000Z";
function coldAndHot() {
  const subscription = decodeObservationSubscription({
    subscriptionId: "subscription:cold",
    sourceKind: "webhook",
    targetKey: "Old workspace signal",
    credentialScopeKey: "fixture",
    filterDigest: "all",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: 1,
    createdAt: received,
    updatedAt: received,
  });
  const events = ["cold", "hot"].map((name) =>
    decodeObservationEvent({
      eventId: "event:" + name,
      subscriptionId: subscription.subscriptionId,
      dedupeKey: "fixture-" + name,
      sourceRef: { sourceId: "source:" + name, revision: 1 },
      occurredAt: name === "cold" ? received : newer,
      receivedAt: newer,
      relayReceivedAt: null,
      summaryTitle: "Known " + name,
      payload: {},
      createdAt: newer,
    }),
  );
  const deliveries = events.map((event) =>
    decodeObservationDelivery({
      deliveryId: "delivery:" + event.eventId,
      subscriptionId: subscription.subscriptionId,
      channel: "notification_view",
      status: "delivered",
      coalesceKey: event.eventId,
      eventIds: [event.eventId],
      sourceRefs: [event.sourceRef],
      createdAt: event.occurredAt,
      updatedAt: event.occurredAt,
      ruleId: null,
      ruleVersion: null,
      grantId: null,
      grantRevision: null,
      sealedAction: null,
      timingGeneration: null,
      dueMonoMs: null,
      claimGeneration: null,
      claimedMonoMs: null,
      executionRef: null,
      reason: null,
    }),
  );
  const cold = events[0]!;
  const hot = events[1]!;
  return {
    cold,
    hot,
    deliveries,
    state: {
      ...emptyObservation,
      subscriptions: { [subscription.subscriptionId]: subscription },
      events: { [hot.eventId]: hot },
      deliveries: Object.fromEntries(deliveries.map((delivery) => [delivery.deliveryId, delivery])),
    },
  };
}

function ScopedDirectory({ registry }: { readonly registry: AtomRegistry.AtomRegistry }) {
  const [focused, setFocused] = useState<ResourceRefOf<"observation"> | null>(null);
  vi.mocked(openWorkspaceInboxTarget).mockImplementation((resource) => {
    if (resource.kind === "observation") setFocused(resource);
    return true;
  });
  return (
    <RegistryContext.Provider value={registry}>
      <Directory />
      {focused && <ObservationFocusedView container="resources" resource={focused} visible />}
    </RegistryContext.Provider>
  );
}

it("pins one live subscription and restores the same moved widget without reading or archiving its event", async () => {
  const { state, hot } = coldAndHot();
  const registry = AtomRegistry.make();
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const dispatch = vi.fn(async () => true);
  snapshot = {
    environmentId,
    status: "ready",
    dispatch,
    projection: projectAttention({
      domainState: emptyDomainProjectionState,
      observationState: state,
    }),
  };
  source.resolve.mockClear();
  try {
    await using screen = await render(
      <SpaceStoreContext value={store}>
        <ScopedDirectory registry={registry} />
      </SpaceStoreContext>,
      { router: false },
    );
    async function pin() {
      await screen.getByRole("button", { name: "Inbox", exact: true }).click();
      await screen.getByRole("button", { name: "Expand message: Environment monitoring" }).click();
      await screen.getByRole("button", { name: "Pin source" }).click();
    }
    await pin();
    const pane = store.getSnapshot().effectiveLayout.floating[0]!;
    expect(pane.pinned).toBe(true);
    expect(pane.viewGroup.views[0]?.resource).toEqual({
      kind: "activity-feed",
      filter: { subscriptionId: hot.subscriptionId },
    });
    const bounds = { x: 110, y: 145, width: 360, height: 290 };
    await act(() => {
      store.updateFloatingBounds(pane.paneId, bounds);
      store.setFloatingPinned(pane.paneId, false);
      store.setFloatingMinimized(pane.paneId, true);
    });
    await pin();
    expect(store.getSnapshot().effectiveLayout.floating).toMatchObject([
      { paneId: pane.paneId, bounds, pinned: true, minimized: false },
    ]);
    expect(source.resolve).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    registry.dispose();
    store.dispose();
  }
});

it("pins the running work overview without dispatching a worker command", async () => {
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const dispatch = vi.fn(async () => true);
  project(false, dispatch);
  try {
    await using screen = await render(
      <SpaceStoreContext value={store}>
        <Directory />
      </SpaceStoreContext>,
      { router: false },
    );
    await screen.getByRole("button", { name: "Inbox", exact: true }).click();
    await screen.getByRole("button", { name: "Pin background work" }).click();
    expect(store.getSnapshot().effectiveLayout.floating[0]?.viewGroup.views[0]?.resource).toEqual({
      kind: "background-work",
      filter: {},
    });
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    store.dispose();
  }
});

it("opens subscription activity from a single notification without opening the event or another subscription", async () => {
  const { state, hot } = coldAndHot();
  const registry = AtomRegistry.make();
  snapshot = {
    environmentId,
    status: "ready",
    projection: projectAttention({
      domainState: emptyDomainProjectionState,
      observationState: state,
    }),
    dispatch: vi.fn(async () => true),
  };
  vi.mocked(openWorkspaceInboxTarget).mockClear();
  source.resolve.mockClear();
  try {
    await using screen = await render(<ScopedDirectory registry={registry} />, { router: false });
    await screen.getByRole("button", { name: "Inbox", exact: true }).click();
    await screen.getByRole("button", { name: "Expand message: Environment monitoring" }).click();
    await screen.getByRole("button", { name: "Subscription activity" }).click();
    expect(openWorkspaceInboxTarget).toHaveBeenCalledExactlyOnceWith(
      {
        kind: "activity-feed",
        filter: { subscriptionId: hot.subscriptionId },
      },
      defaultSpaceStore,
    );
    expect(source.resolve).not.toHaveBeenCalled();
  } finally {
    registry.dispose();
  }
});

it.each(["cold", "hot", "revoked"] as const)(
  "verifies a %s notification on the current Host and reads its exact event once, without exposing it after re-pairing",
  async (kind) => {
    await page.viewport(1200, 900);
    const { cold, hot, state } = coldAndHot();
    const event = kind === "cold" ? cold : hot;
    const stream = Atom.make(AsyncResult.success(state));
    using _projection = vi.spyOn(exodusStreams, "observationProjection").mockReturnValue(stream);
    const projection = projectAttention({
      domainState: emptyDomainProjectionState,
      observationState: state,
    });
    // Both private cards intentionally have the same redacted title.
    const index = projection.card.activityEntries.findIndex(
      (item) => item.inboxObservationTarget?.eventId === event.eventId,
    );
    expect(index).toBeGreaterThanOrEqual(0);
    const notice = projection.card.activityEntries[index]!;
    expect(projection.card.activityEntries.map((entry) => entry.summary)).toEqual([
      "Environment monitoring",
      "Environment monitoring",
    ]);
    if (kind === "cold") expect(notice.inboxNotification).toBeUndefined();
    else expect(notice.inboxNotification?.eventId).toBe(hot.eventId);
    const exact = notice.inboxObservationTarget!;
    const { sourceRevision, ...resource } = exact;
    expect(exact).toEqual({
      kind: "observation",
      subscriptionId: event.subscriptionId,
      eventId: event.eventId,
      sourceId: event.sourceRef.sourceId,
      sourceRevision: event.sourceRef.revision,
    });
    const successful = {
      _tag: "Success",
      value: {
        status: "allowed",
        route: {
          resource,
          sourceId: event.sourceRef.sourceId,
          revision: sourceRevision,
          observationEvent: {
            eventId: event.eventId,
            subscriptionVersion: state.subscriptions[event.subscriptionId]!.version,
            occurredAt: event.occurredAt,
            summaryTitle: "Private observation event",
          },
        },
      },
    };
    const missingRevision = {
      ...successful,
      value: { ...successful.value, route: { ...successful.value.route, revision: undefined } },
    };
    const pending = Promise.withResolvers<typeof successful>();
    source.resolve
      .mockReset()
      .mockResolvedValueOnce({
        _tag: "Success",
        value: { status: "denied", reason: "source_scope_denied" },
      })
      .mockResolvedValueOnce(missingRevision)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(successful);
    const registry = AtomRegistry.make();
    snapshot = { environmentId, status: "ready", projection, dispatch: vi.fn(async () => true) };
    vi.mocked(openWorkspaceInboxTarget).mockClear();
    source.connectedArchiveOwner = true;
    try {
      await using screen = await render(<ScopedDirectory registry={registry} />, { router: false });
      await screen.getByRole("button", { name: "Inbox", exact: true }).click({ timeout: 2500 });
      await screen.getByRole("button", { name: "Expand group · 2 items" }).click({ timeout: 2500 });
      await screen
        .getByRole("button", { name: "Expand message: Environment monitoring", exact: true })
        .nth(index)
        .click({ timeout: 2500 });
      const go = screen.getByRole("button", { name: "Go to source", exact: true });
      await go.click({ timeout: 2500 });
      await expect
        .element(screen.getByText("Access to this source is currently unavailable."), {
          timeout: 2500,
        })
        .toBeVisible();
      await go.click({ timeout: 2500 });
      await expect.poll(() => source.resolve.mock.calls.length, { timeout: 2500 }).toBe(2);
      expect(openWorkspaceInboxTarget).not.toHaveBeenCalled();
      await go.click({ timeout: 2500 });
      const generation = environmentSessionGenerationAtom(
        connectionAtomRuntime,
        environmentId,
      ) as ReturnType<typeof import("effect/reactivity").Atom.make<number>>;
      await act(async () => {
        registry.set(generation, 8);
        pending.resolve(successful);
        await pending.promise;
      });
      expect(openWorkspaceInboxTarget).not.toHaveBeenCalled();
      await screen.getByRole("button", { name: "Expand group · 2 items" }).click({ timeout: 2500 });
      await screen
        .getByRole("button", { name: "Expand message: Environment monitoring", exact: true })
        .nth(index)
        .click({ timeout: 2500 });
      await go.click({ timeout: 2500 });
      await expect
        .element(screen.getByText("Focused event: Private observation event"), { timeout: 2500 })
        .toBeVisible();
      expect(source.resolve.mock.calls).toEqual(
        Array.from({ length: 4 }, () => [
          {
            environmentId,
            input: { target: exact, includeObservationEvent: true },
          },
        ]),
      );
      expect(openWorkspaceInboxTarget).toHaveBeenCalledExactlyOnceWith(exact, defaultSpaceStore);
      expect(screen.getByText("Fact history").elements()).toHaveLength(0);
      if (kind === "cold") {
        const first = registry.get(observationFocusReceipts).values().next().value!;
        await act(() => {
          for (let i = 1; i <= 32; i++) {
            const eventId = ObservationEventId.make(`event:${i}`);
            openWithVerifiedObservationFocus(
              registry,
              { ...exact, eventId, sourceId: SourceId.make(`source:${i}`) },
              { ...first, summary: { ...first.summary, eventId } },
              () => true,
            );
          }
        });
        expect(registry.get(observationFocusReceipts).size).toBe(32);
        const title = screen.getByText("Focused event: Private observation event");
        await expect.element(title).not.toBeInTheDocument();
        source.resolve.mockResolvedValueOnce(successful);
        await screen.getByRole("button", { name: "Inbox", exact: true }).click();
        await screen.getByRole("button", { name: "Expand group · 2 items" }).click();
        await screen
          .getByRole("button", { name: "Expand message: Environment monitoring", exact: true })
          .nth(index)
          .click();
        await go.click({ timeout: 2500 });
        await expect.element(title).toBeVisible();
        expect(source.resolve).toHaveBeenCalledTimes(5);
        await act(() => registry.set(generation, 9));
        await expect.element(title).not.toBeInTheDocument();
        return;
      }
      if (kind === "revoked") {
        const subscription = state.subscriptions[event.subscriptionId]!;
        const update = (status: ObservationSubscription["status"]) =>
          act(() =>
            registry.set(
              stream,
              AsyncResult.success({
                ...state,
                subscriptions: {
                  [event.subscriptionId]: {
                    ...subscription,
                    status,
                    version: EntityVersion.make(2),
                  },
                },
              }),
            ),
          );
        await update("paused");
        await expect
          .element(screen.getByText("Focused event: Private observation event"))
          .toBeVisible();
        await update("revoked");
        await expect.poll(() => registry.get(observationFocusReceipts).size).toBe(0);
        await update("active");
        expect(
          screen.getByText("Focused event: Private observation event").elements(),
        ).toHaveLength(0);
        return;
      }
      const primary = primaryEnvironmentIdAtom as ReturnType<
        typeof import("effect/reactivity").Atom.make<EnvironmentId | null>
      >;
      await act(() => registry.set(primary, EnvironmentId.make("different-host")));
      await expect
        .element(screen.getByText("Reopen this event to verify access to its source."), {
          timeout: 2500,
        })
        .toBeVisible();
      expect(screen.getByText("Focused event: Private observation event").elements()).toHaveLength(
        0,
      );
      expect(source.resolve).toHaveBeenCalledTimes(4);
      expect(snapshot.dispatch).not.toHaveBeenCalled();
    } finally {
      source.connectedArchiveOwner = false;
      registry.dispose();
    }
  },
);

it("labels an unversioned notification as listener history and never requests a single-event read", async () => {
  const { deliveries, cold, state } = coldAndHot();
  const delivery = deliveries[0]!;
  const registry = AtomRegistry.make();
  snapshot = {
    environmentId,
    status: "ready",
    dispatch: vi.fn(async () => true),
    projection: projectAttention({
      domainState: emptyDomainProjectionState,
      observationState: {
        ...state,
        deliveries: { [delivery.deliveryId]: { ...delivery, sourceRefs: [] } },
      },
    }),
  };
  const navigate = vi
    .mocked(openWorkspaceInboxTarget)
    .mockReset()
    .mockImplementationOnce(() => {
      throw new Error("Workspace navigation was temporarily unavailable");
    })
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  source.resolve.mockReset();
  try {
    await using screen = await render(<ScopedDirectory registry={registry} />, { router: false });
    await screen.getByRole("button", { name: "Inbox", exact: true }).click();
    expect(screen.getByText("Old workspace signal").elements()).toHaveLength(0);
    await screen.getByRole("button", { name: /· Environment monitoring$/ }).click();
    const history = page.getByRole("button", { name: "View listener history", exact: true });
    const failure = page.getByText("Access to this source is currently unavailable.");
    await history.click();
    await expect.element(failure).toBeVisible();
    expect(navigate).toHaveBeenCalledTimes(1);
    await history.click();
    await expect.element(history).toBeVisible();
    expect(navigate).toHaveBeenCalledTimes(2);
    await history.click();
    await expect.element(history).not.toBeInTheDocument();
    expect(navigate.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [
        { kind: "observation", subscriptionId: cold.subscriptionId },
        defaultSpaceStore,
      ]),
    );
    expect(source.resolve).not.toHaveBeenCalled();
    expect(snapshot.dispatch).not.toHaveBeenCalled();
  } finally {
    registry.dispose();
  }
});

it("keeps Cards first and opens a redacted chronological view inline without resolving sources", async () => {
  const { state } = coldAndHot();
  const projection = projectAttention({
    domainState: emptyDomainProjectionState,
    observationState: state,
  });
  const registry = AtomRegistry.make();
  snapshot = { environmentId, status: "ready", projection, dispatch: vi.fn(async () => true) };
  source.resolve.mockClear();
  try {
    await using screen = await render(<ScopedDirectory registry={registry} />, { router: false });
    await screen.getByRole("button", { name: "Inbox", exact: true }).click();
    const strip = screen.container.querySelector("[data-inbox-views]")!;
    expect(strip.firstElementChild).toHaveAttribute("aria-label", "Cards");
    expect(strip.firstElementChild).toHaveAttribute("aria-pressed", "true");
    expect(strip.lastElementChild).toHaveAttribute("aria-label", "Timeline");
    expect(screen.getByRole("button", { name: "Mail", exact: true }).elements()).toHaveLength(0);
    await screen.getByRole("button", { name: "Timeline", exact: true }).click();
    expect(screen.container.querySelector("[data-inbox-timeline]")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Old workspace signal");
    expect(page.getByRole("dialog").elements()).toHaveLength(0);
    await screen.getByRole("button", { name: "Cards", exact: true }).click();
    expect(screen.container.querySelector("[data-inbox-timeline]")).toBeNull();
    expect(source.resolve).not.toHaveBeenCalled();
  } finally {
    registry.dispose();
  }
});
