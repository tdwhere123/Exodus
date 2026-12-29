import { RegistryContext } from "@effect/atom-react";
import { recordServerClock } from "@exodus/client-runtime/host";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  hostObservationRecord,
  type ObservationEvent,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import {
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ObservationEventId,
  ObservationSubscriptionId,
  PositiveInt,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import ObservationResourceView, {
  ObservationResourceBody,
} from "~/domains/environment/observation/ObservationResourceView";
import {
  bringObservationIntoConversation,
  projectObservationResource,
} from "~/domains/environment/observation/observationViewModel";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { exodusStreams } from "~/environments/exodus";
import "~/space/connected-panel/connected-panel.css";
import { act, fakeTimers, render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const primary = vi.hoisted(() => vi.fn((): string | null => null));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: primary,
}));

const FIXED_ISO = "2026-11-30T10:00:00.000Z";
const SUBSCRIPTION_ID = ObservationSubscriptionId.make("sub-news");
const EVENT_ID = ObservationEventId.make("evt-news");
const CONVERSATION_ID = ConversationId.make("conv-current");

const subscription = {
  subscriptionId: SUBSCRIPTION_ID,
  sourceKind: "external.news",
  targetKey: "https://example.com/feed.xml",
  credentialScopeKey: "user:news",
  filterDigest: "news:v1:digest",
  ownerKind: "user_private",
  ownerId: "user",
  projectId: null,
  exclusiveBotId: null,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: FIXED_ISO,
  updatedAt: FIXED_ISO,
} as ObservationSubscription;

const event = {
  eventId: EVENT_ID,
  subscriptionId: SUBSCRIPTION_ID,
  summaryTitle: "Launch window",
  payload: { _tag: "rate_limited", reason: "slow down" },
} as unknown as ObservationEvent;

describe("Observation resource view", () => {
  it("updates and expires memory samples while the same detail remains open", async ({
    onTestFinished,
  }) => {
    const start = Date.parse(FIXED_ISO) + 300_000;
    const clientStart = start + 60_000;
    using _timers = fakeTimers({ now: clientStart });
    const host = EnvironmentId.make("memory-host");
    const exchange = { requestedAtMs: clientStart, receivedAtMs: clientStart };
    recordServerClock(host, { ...exchange, serverTimeMs: start });
    const snapshot = (sampledAt: number, status: "fresh" | "stale" = "fresh") =>
      AsyncResult.success({
        epoch: "admission",
        revision: 1,
        reservedBytes: 0,
        availableBytes: 1024,
        notices: [],
        operations: [],
        hostResources: {
          epoch: "memory",
          revision: sampledAt - start + 1,
          sampledAt,
          freshness: { status, maxStalenessMs: 6000 },
          availableMemoryBytes: 1024,
          totalMemoryBytes: 2048,
          cpuCount: 2,
          cpuUtilization: null,
          provenance: {
            availableMemoryBytes: "proc_meminfo",
            totalMemoryBytes: "proc_meminfo",
            cpuCount: "os_sysinfo",
            cpuUtilization: "unknown",
            cgroupHeadroom: "unknown",
          },
          measurementScope: {
            memoryDomain: "host_mem_available",
            containment: "host_only",
            cgroupPath: null,
          },
        },
      } satisfies PhysicalResourceAdmissionProjectionSnapshotSchema);
    const stream = Atom.make(snapshot(start));
    const registry = AtomRegistry.make();
    primary.mockReturnValue(host);
    const subscriptionStream = vi.spyOn(exodusStreams, "physicalResource").mockReturnValue(stream);
    onTestFinished(() => {
      recordServerClock(host, { ...exchange, serverTimeMs: undefined });
      primary.mockReturnValue(null);
      subscriptionStream.mockRestore();
      registry.dispose();
    });
    const memory = {
      ...subscription,
      sourceKind: "builtin.host-perception",
      ...hostObservationRecord({
        belowBytes: PositiveInt.make(1),
        recoverBytes: PositiveInt.make(2),
        belowSeconds: PositiveInt.make(10),
        recoverSeconds: PositiveInt.make(5),
      }),
    };
    const projection = projectObservationResource(
      {
        status: "ready",
        error: null,
        state: {
          ...emptyObservationProjectionState,
          subscriptions: { [SUBSCRIPTION_ID]: memory },
        },
      },
      SUBSCRIPTION_ID,
    );
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RegistryContext.Provider value={registry}>
          <ObservationResourceBody
            visible
            projection={{ ...projection, coveredThroughAt: FIXED_ISO, lastSyncAt: FIXED_ISO }}
            supportedModes={["latest_snapshot"]}
            historyItems={[]}
            historyStatus="ready"
            historyError={null}
            hasNewerPage={false}
            hasOlderPage={false}
            onNewerPage={vi.fn()}
            onOlderPage={vi.fn()}
            bringNotice={null}
            onBringIntoConversation={vi.fn()}
          />
        </RegistryContext.Provider>
      </GTProvider>,
    );
    const label = page.getByText("Latest host memory sample").element();
    const value = () => label.nextElementSibling?.textContent;
    expect(value()).toBe(new Date(start).toISOString());
    await act(() => vi.advanceTimersByTime(5000));
    await act(() => registry.set(stream, snapshot(start + 5000)));
    await act(() => vi.advanceTimersByTime(2000));
    expect(value()).toBe(new Date(start + 5000).toISOString());
    await act(() => vi.advanceTimersByTime(4001));
    expect(value()).toBe("Unknown");
    await act(() => registry.set(stream, snapshot(start + 11001, "stale")));
    expect(value()).toBe("Unknown");
    await act(() => registry.set(stream, snapshot(start + 12000)));
    expect(value()).toBe("Unknown");
    // Host is 60s ahead. The handshake took 40ms, a later push only 10ms.
    const receivedAtMs = clientStart + 11001;
    recordServerClock(host, {
      requestedAtMs: receivedAtMs - 40,
      receivedAtMs,
      serverTimeMs: receivedAtMs + 60_000 - 20,
    });
    const pushed = receivedAtMs + 60_000;
    await act(() => vi.advanceTimersByTime(10));
    await act(() => registry.set(stream, snapshot(pushed)));
    expect(value()).toBe("Unknown");
    await act(() => vi.advanceTimersByTime(10));
    expect(value()).toBe(new Date(pushed).toISOString());
    await act(() => vi.advanceTimersByTime(6001));
    expect(value()).toBe("Unknown");
    await expect.element(page.getByText(FIXED_ISO)).toBeVisible();
  });

  it("uses registered poll evidence instead of a previous failure event", () => {
    const item = {
      ...subscription,
      sourceKind: "external.releases",
      collection: {
        lastAttemptAt: FIXED_ISO,
        lastSuccessAt: FIXED_ISO,
        failure: null,
        retryAt: null,
      },
    };
    const projected = projectObservationResource(
      {
        status: "ready",
        error: null,
        state: {
          ...emptyObservationProjectionState,
          subscriptions: { [SUBSCRIPTION_ID]: item },
          events: { [EVENT_ID]: event },
        },
      },
      SUBSCRIPTION_ID,
    );
    expect(projected.failure).toBeNull();
    expect(projected.lastSyncAt).toBe(FIXED_ISO);
  });
  it("distinguishes incomplete links from an empty result and ignores old Forge failure events", () => {
    const state = {
      ...emptyObservationProjectionState,
      subscriptions: { [SUBSCRIPTION_ID]: { ...subscription, sourceKind: "builtin.issue" } },
      events: { [EVENT_ID]: event },
    };
    const syncing = projectObservationResource(
      { status: "syncing", state, error: null },
      SUBSCRIPTION_ID,
    );
    expect(syncing.linked).toBeNull();
    const ready = projectObservationResource(
      { status: "ready", state, error: null },
      SUBSCRIPTION_ID,
      EVENT_ID,
    );
    expect(ready.linked).toEqual({ activeRules: 0, unrevokedDisclosures: 0 });
    expect(ready.failure).toBeNull();
    expect(ready.focusedTitle).toBe(event.summaryTitle);
    const missing = projectObservationResource(
      { status: "ready", state, error: null },
      ObservationSubscriptionId.make("other"),
      EVENT_ID,
    );
    expect(missing.linked).toBeNull();
    expect(missing.focusedTitle).toBeNull();
  });

  it("shows coverage, a history gap, private-source copy, and a non-authorizing clue", async () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONVERSATION_ID }, "user-select");
    store.setDraftText(CONVERSATION_ID, "Draft");
    const setExplicitTarget = vi.spyOn(store, "setExplicitTarget");
    const onNewerPage = vi.fn();

    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ObservationResourceBody
          visible
          projection={{
            subscription,
            linked: { activeRules: 2, unrevokedDisclosures: 1 },
            coverageMode: "history_gap",
            hasHistoryGap: true,
            gapReason: "The feed was offline",
            coveredFromAt: FIXED_ISO,
            coveredThroughAt: FIXED_ISO,
            lastSyncAt: FIXED_ISO,
            intervals: [],
            clues: [
              {
                correlationId: "corr-1",
                eventId: EVENT_ID,
                targetKind: "conversation",
                targetId: CONVERSATION_ID,
                summaryTitle: "Launch window",
              },
            ],
            collection: {
              lastAttemptAt: FIXED_ISO,
              lastSuccessAt: null,
              failure: "auth_failed",
              retryAt: null,
            },
            failure: null,
            focusedTitle: "Launch window",
          }}
          supportedModes={["push_stream", "latest_snapshot"]}
          historyItems={[event]}
          historyStatus="ready"
          historyError={null}
          hasNewerPage
          hasOlderPage={false}
          onNewerPage={onNewerPage}
          onOlderPage={vi.fn()}
          bringNotice={null}
          onBringIntoConversation={(item) => {
            bringObservationIntoConversation(store, {
              subscriptionId: item.subscriptionId,
              eventId: item.eventId,
              label: item.summaryTitle,
              excerpt: item.summaryTitle,
            });
          }}
        />
      </GTProvider>,
    );

    await expect.element(page.getByText("History gap:", { exact: false })).toBeVisible();
    await expect.element(page.getByText("The feed was offline", { exact: false })).toBeVisible();
    await expect
      .element(page.getByText("This is a personal source", { exact: false }))
      .toBeVisible();
    await expect
      .element(page.getByText("This link does not grant access", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText("Access denied", { exact: false })).toBeVisible();
    await expect.element(page.getByText("Last successful sync")).toBeVisible();
    await expect.element(page.getByText("Unrevoked disclosure grants")).toBeVisible();
    await expect.element(page.getByText(/Linked rules will stop receiving/)).toBeVisible();
    await expect.element(page.getByText("Unknown")).toBeVisible();
    await expect
      .element(page.getByText("The saved cursor uses the latest snapshot", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText("Rate limited")).toBeVisible();

    await page.getByRole("button", { name: "Bring into the current conversation" }).click();
    expect(setExplicitTarget).not.toHaveBeenCalled();
    expect(store.getActiveTarget()).toEqual({ conversationId: CONVERSATION_ID });
    expect(store.getDraft(CONVERSATION_ID)?.selection?.resource).toMatchObject({
      kind: "observation",
      subscriptionId: SUBSCRIPTION_ID,
      eventId: EVENT_ID,
    });
    expect(store.getDraft(CONVERSATION_ID)?.text).toBe("Draft");

    await page.getByRole("button", { name: "Next page" }).click();
    expect(onNewerPage).toHaveBeenCalledOnce();
    expect(
      page.getByRole("button", { name: "Previous page" }).element().hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each(["ltr", "rtl"] as const)(
    "scrolls a full fact history page without scrolling the Workbench card (%s)",
    async (direction) => {
      const next = vi.fn();
      const items = Array.from({ length: 20 }, (_, index) => ({
        ...event,
        eventId: ObservationEventId.make(`local-fact-${index + 1}`),
        summaryTitle: `Local fact ${index + 1}`,
        payload: null,
      }));
      await using screen = await render(
        <GTProvider locale="en" translations={{ en: {} }}>
          <button type="button">Before observation</button>
          <div
            data-exodus-shell=""
            dir={direction}
            style={{ width: 320, height: 360, display: "flex", flexDirection: "column" }}
          >
            <div data-connected="card">
              <ObservationResourceBody
                visible
                projection={{
                  subscription,
                  linked: null,
                  coverageMode: "latest_snapshot",
                  hasHistoryGap: false,
                  gapReason: null,
                  coveredFromAt: FIXED_ISO,
                  coveredThroughAt: FIXED_ISO,
                  lastSyncAt: FIXED_ISO,
                  collection: null,
                  intervals: [],
                  clues: [],
                  failure: null,
                  focusedTitle: null,
                }}
                supportedModes={[]}
                historyItems={items}
                historyStatus="ready"
                historyError={null}
                hasNewerPage
                hasOlderPage={false}
                onNewerPage={next}
                onOlderPage={vi.fn()}
                bringNotice={null}
                onBringIntoConversation={vi.fn()}
              />
            </div>
          </div>
        </GTProvider>,
      );
      const region = screen.getByRole("region", { name: "Observation", exact: true });
      const viewport = region.element();
      const card = viewport.parentElement!;
      const heading = screen.getByRole("heading", { name: "Observation", exact: true });
      const lastFact = screen.getByText("Local fact 20", { exact: true });
      const nextPage = screen.getByRole("button", { name: "Next page" });
      const insideScrollViewport = (element: Element) => {
        const item = element.getBoundingClientRect();
        const clip = viewport.getBoundingClientRect();
        return item.top >= clip.top && item.bottom <= clip.bottom;
      };

      expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
      expect(insideScrollViewport(heading.element())).toBe(true);
      expect(insideScrollViewport(nextPage.element())).toBe(false);

      // Playwright drives a real wheel gesture; programmatic scroll can mask overflow:hidden.
      await userEvent.wheel(region, { delta: { y: 3_000 } });
      await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
      await expect.poll(() => insideScrollViewport(lastFact.element())).toBe(true);
      await expect.poll(() => insideScrollViewport(nextPage.element())).toBe(true);
      expect(card.scrollTop).toBe(0);
      await nextPage.click();
      expect(next).toHaveBeenCalledOnce();

      await screen.getByRole("button", { name: "Before observation" }).click();
      await userEvent.tab();
      await expect.element(region).toHaveFocus();
      await userEvent.keyboard("{Home}");
      await expect.poll(() => viewport.scrollTop).toBe(0);
      await userEvent.keyboard("{PageDown}");
      await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
    },
  );

  it("unmounts the observation view without a subscription pause control", async () => {
    const screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <AppAtomRegistryProvider>
          <ObservationResourceView
            resource={{ kind: "observation", subscriptionId: SUBSCRIPTION_ID }}
            container="sheet"
            visible
          />
        </AppAtomRegistryProvider>
      </GTProvider>,
    );
    await expect
      .element(page.getByText("Closing this view does not stop the subscription."))
      .toBeVisible();
    screen.unmount();
  });
});
