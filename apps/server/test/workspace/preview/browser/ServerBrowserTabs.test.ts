// @effect-diagnostics-next-line nodeBuiltinImport:off - Playwright download mocks perform real file operations outside the Effect runtime.

import { it } from "@effect/vitest";
import { PreviewTabId, type PreviewAutomationSnapshot, type PreviewAutomationStatus } from "@exodus/contracts/workspace";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { type Page } from "playwright-core";
import { beforeEach, expect, vi } from "vite-plus/test";

import * as Broker from "../../../../src/workspace/preview/session/PreviewAutomationBroker.ts";
import * as Manager from "../../../../src/workspace/preview/session/Manager.ts";
import * as ServerBrowser from "../../../../src/workspace/preview/browser/ServerBrowser.ts";

vi.mock("../../../../src/workspace/preview/browser/ServerBrowserContexts.ts", () =>
  import("./ServerBrowserHarness.ts"),
);

import {
  asSession,
  browserTestDependencies,
  browserTestState,
  contexts,
  contextRequests,
  desktopConnections,
  desktopDetaches,
  makeContext,
  releasedDesktopTabs,
  resetServerBrowserFixture,
  scope,
  shownDesktopTabs,
  viewerInput,
} from "./ServerBrowserHarness.ts";

const layer = ServerBrowser.layer.pipe(Layer.provideMerge(browserTestDependencies));
const ready = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  const broker = yield* Broker.PreviewAutomationBroker;
  yield* Effect.yieldNow;
  const opened = yield* broker.invoke<PreviewAutomationStatus>({
    scope,
    operation: "open",
    input: { reuseExistingTab: false, show: false },
  });
  const tabId = PreviewTabId.make(opened.tabId!);
  return { browser, broker, tabId };
});

beforeEach(resetServerBrowserFixture);

it.effect("enforces provider ownership and explicit targets when a session has multiple tabs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const foreign = yield* broker
        .invoke<void>({
          scope: asSession("agent-b"),
          tabId,
          operation: "navigate",
          input: { url: "http://localhost:5173/foreign" },
        })
        .pipe(Effect.flip);
      expect(foreign).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "agentMismatch",
      });
      expect(contexts[0]!.page.goto).not.toHaveBeenCalledWith(
        "http://localhost:5173/foreign",
        expect.anything(),
      );
      yield* broker.invoke<PreviewAutomationSnapshot>({
        scope: asSession("agent-b"),
        tabId,
        operation: "snapshot",
        input: {},
      });
      const foreignEvaluate = yield* broker
        .invoke<void>({
          scope: asSession("agent-b"),
          tabId,
          operation: "evaluate",
          input: { expression: "read()" },
        })
        .pipe(Effect.flip);
      expect(foreignEvaluate).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "agentMismatch",
      });
      yield* broker.invoke({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const ambiguous = yield* broker
        .invoke<void>({ scope, operation: "evaluate", input: { expression: "ambiguous()" } })
        .pipe(Effect.flip);
      expect(ambiguous).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "tabRequired",
      });
      const ambiguousStop = yield* broker
        .invoke<void>({ scope, operation: "recordingStop", input: {} })
        .pipe(Effect.flip);
      expect(ambiguousStop).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "tabRequired",
      });
      const explicitStop = yield* broker
        .invoke<void>({ scope, tabId, operation: "recordingStop", input: {} })
        .pipe(Effect.flip);
      expect(explicitStop).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        cause: { _tag: "PreviewAutomationRecordingNotActiveError" },
      });
      const result = yield* broker.invoke({
        scope,
        tabId,
        operation: "evaluate",
        input: { expression: "owned()" },
      });
      expect(result).toBe("evaluated");
      expect(contexts).toHaveLength(2);

      const manager = yield* Manager.PreviewManager;
      const unclaimed = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
      });
      const closeUnclaimed = yield* broker
        .invoke<void>({
          scope,
          tabId: PreviewTabId.make(unclaimed.tabId),
          operation: "close",
          input: {},
        })
        .pipe(Effect.flip);
      expect(closeUnclaimed).toMatchObject({
        _tag: "PreviewAutomationControlInterruptedError",
        reason: "unclaimedTab",
      });
      expect(closeUnclaimed.message).toBe(
        "This tab has no agent owner. Ask the user to close it in the browser panel.",
      );
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toContainEqual(
        expect.objectContaining({ tabId: unclaimed.tabId }),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("closing an isolated tab closes its context only after the page closes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const context = contexts[0]!;
      const page = context.page;
      page.beforeUnload = "listen";
      page.unloadGate = Promise.withResolvers<void>();
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      expect(context.close).not.toHaveBeenCalled();
      expect(page.isClosed()).toBe(false);
      page.unloadGate.resolve();
      yield* Effect.promise(() => context.closing.promise);
      expect(page.isClosed()).toBe(true);
      expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("closing a tab force-closes a page that never finishes unloading", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const context = contexts[0]!;
      const page = context.page;
      page.beforeUnload = "listen";
      page.unloadGate = Promise.withResolvers<void>();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      vi.advanceTimersByTime(4_999);
      expect(page.isClosed()).toBe(false);
      expect(context.close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(page.isClosed()).toBe(true);
      yield* Effect.promise(() => context.closing.promise);
      expect(vi.getTimerCount()).toBe(0);
    }).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers()))),
  ).pipe(Effect.provide(layer)),
);

it.effect("closing a tab with an unsaved-changes guard still closes it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      // A profile context is shared, so closing the tab cannot fall back to closing its context.
      const reportProfiles = yield* browser.profileReporter;
      yield* reportProfiles({
        profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
        defaultProfileId: "profile-work",
      });
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "profile-work" },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      const page = contexts[0]!.page;
      page.beforeUnload = "guard";
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      // The mock raises the dialog inside `close`, so an unanswered guard leaves the page open here.
      expect(page.beforeUnloadDialog).not.toBeNull();
      expect(page.beforeUnloadDialog!.accept).toHaveBeenCalledTimes(1);
      expect(page.isClosed()).toBe(true);
      expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a tab whose renderer crashes stays open instead of vanishing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const url = `https://example.com/app?${"a".repeat(3000)}`;
      contexts[0]!.page.commit(url);
      yield* Effect.promise(() => contexts[0]!.page.emitAsync("crash"));
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(tabId);
      expect(status.loadError).toEqual({
        url: url.slice(0, 2048),
        code: -2,
        description: "Page crashed",
      });
      // The crashed page cannot load anything again, so Reload goes to the page that replaced it.
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      yield* viewer.input({ type: "reload" });
      expect(contexts[1]!.page.goto).toHaveBeenCalledWith(url, expect.anything());
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a tab showing a data: page reports its URL without the content", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const sibling = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      yield* Effect.promise(() => contexts[1]!.page.goto("data:text/html,<p>SIBLING-SECRET</p>"));
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.promise(() => contexts[0]!.page.goto("data:text/html,<p>SECRET-KEY</p>"));
      let event = yield* PubSub.take(events);
      while (
        event.type !== "navigated" ||
        event.tabId !== tabId ||
        event.snapshot.navStatus._tag !== "Success"
      ) {
        event = yield* PubSub.take(events);
      }
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(event.snapshot.navStatus).toMatchObject({ url: "data:text/html,…" });
      expect(status.url).toBe("data:text/html,…");
      expect(status.tabs?.find((entry) => entry.tabId === tabId)?.url).toBe("data:text/html,…");
      expect(status.tabs?.find((entry) => entry.tabId === sibling.tabId)?.url).toBe(
        "data:text/html,…",
      );
      expect(JSON.stringify([event, status])).not.toContain("SECRET-KEY");
      expect(JSON.stringify([event, status])).not.toContain("SIBLING-SECRET");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect(
  "agents read a human's tab with no arguments and act on it only while nobody drives",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* Effect.yieldNow;
        const opened = yield* manager.open({
          threadId: scope.thread.threadId,
          url: "http://localhost:5173/mine",
          runtime: "server",
        });
        const tabId = PreviewTabId.make(opened.tabId);
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "status",
          input: {},
        });
        expect(status).toMatchObject({
          tabId,
          control: { owner: "human", ownedByCaller: false },
        });
        expect(status.tabs).toEqual([
          expect.objectContaining({ tabId, owner: "human", ownedByCaller: false, visible: true }),
        ]);
        const evaluated = yield* broker
          .invoke<void>({ scope, operation: "evaluate", input: { expression: "read()" } })
          .pipe(Effect.flip);
        expect(evaluated).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        yield* broker.invoke<PreviewAutomationSnapshot>({
          scope,
          tabId,
          operation: "snapshot",
          input: {},
        });
        const refused = yield* broker
          .invoke<void>({
            scope,
            tabId,
            operation: "navigate",
            input: { url: "http://localhost:5173/agent" },
          })
          .pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "PreviewAutomationControlInterruptedError",
          reason: "humanControl",
        });
        yield* viewer.input({ type: "releaseControl" });
        const released = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(released.control).toMatchObject({ owner: "unclaimed", ownedByCaller: false });
        yield* broker.invoke({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "http://localhost:5173/agent" },
        });
        expect(contexts[0]!.page.goto).toHaveBeenCalledWith(
          "http://localhost:5173/agent",
          expect.anything(),
        );
        yield* viewer.input({ type: "takeControl" });
        const retaken = yield* broker
          .invoke<void>({ scope, tabId, operation: "press", input: { key: "Enter" } })
          .pipe(Effect.flip);
        expect(retaken).toMatchObject({ reason: "humanControl" });
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { budget: "agent", limit: 8 },
  { budget: "server", limit: 32 },
])("opens and popups reserve the $budget budget before session creation", ({ budget, limit }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, browser, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const open = (target = scope) =>
        broker.invoke<PreviewAutomationStatus>({
          scope: target,
          operation: "open",
          input: { reuseExistingTab: false, show: false },
        });
      for (let index = 1; index < limit - 3; index++) {
        yield* open(budget === "agent" ? scope : asSession(`other-${Math.floor(index / 8)}`));
      }

      const sessionGate = Promise.withResolvers<void>();
      const launchGate = (browserTestState.contextGate = Promise.withResolvers<void>());
      const sessionStarted = Promise.withResolvers<void>();
      const realOpen = manager.open;
      const delayedOpen = vi.spyOn(manager, "open").mockImplementation((input) =>
        Effect.promise(() => {
          sessionStarted.resolve();
          return sessionGate.promise;
        }).pipe(Effect.andThen(realOpen(input))),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          sessionGate.resolve();
          launchGate.resolve();
          delayedOpen.mockRestore();
        }),
      );
      const events = yield* manager.subscribeEvents;
      const first = yield* open().pipe(Effect.result, Effect.forkScoped);
      yield* Effect.promise(() => sessionStarted.promise);
      const popup = makeContext();
      const resized = Promise.withResolvers<void>();
      const setViewportSize = popup.page.setViewportSize;
      popup.page.setViewportSize = vi.fn(async (size) => {
        await setViewportSize(size);
        if (size?.width === 900) resized.resolve();
      });
      const newCDPSession = popup.newCDPSession;
      popup.newCDPSession = async (target) => {
        await launchGate.promise;
        return newCDPSession(target);
      };
      contexts[0]!.page.emit("popup", popup.page);
      const last = yield* open().pipe(Effect.result, Effect.forkScoped);
      const overflow = yield* open().pipe(Effect.result, Effect.forkScoped);
      // The host processes this after the opens, while manager creation is blocked.
      const reused = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "open",
        input: { show: false },
      });
      expect(reused.tabId).toBe(tabId);
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(
        limit - 3,
      );

      sessionGate.resolve();
      for (let count = 0; count < 3; count++) {
        let event = yield* PubSub.take(events);
        while (event.type !== "opened") event = yield* PubSub.take(events);
        yield* manager.resize({
          threadId: scope.thread.threadId,
          tabId: event.tabId,
          viewport: { _tag: "freeform", width: 900, height: 700 },
        });
      }
      // The same slots must stay reserved after publication, while pages are still opening.
      const duringLaunch = yield* open().pipe(Effect.result, Effect.forkScoped);
      const rejectedPopup = makeContext();
      contexts[0]!.page.emit("popup", rejectedPopup.page);
      yield* broker.invoke({ scope, tabId, operation: "status", input: {} });
      launchGate.resolve();

      expect((yield* Fiber.join(first))._tag).toBe("Success");
      expect((yield* Fiber.join(last))._tag).toBe("Success");
      for (const fiber of [overflow, duringLaunch]) {
        expect(yield* Fiber.join(fiber)).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "PreviewAutomationControlInterruptedError", reason: "tabLimit" },
        });
      }
      yield* Effect.promise(() => resized.promise);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      for (const session of sessions)
        yield* browser.attachViewer(viewerInput(session.tabId, false));
      expect(sessions).toHaveLength(limit);
      expect(popup.page.isClosed()).toBe(false);
      expect(rejectedPopup.page.isClosed()).toBe(true);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.tabs).toHaveLength(limit);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("failed session and browser launches release capacity, as does closing a tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const open = broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      for (let count = 1; count < 7; count++) yield* open;
      const failSession = vi
        .spyOn(manager, "open")
        .mockImplementationOnce(() => Effect.die(new Error("session creation failed")));
      yield* Effect.addFinalizer(() => Effect.sync(() => failSession.mockRestore()));
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      failSession.mockRestore();
      const events = yield* manager.subscribeEvents;
      browserTestState.contextFailure = new Error("Chromium launch failed");
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      let failedSession = yield* PubSub.take(events);
      while (failedSession.type !== "opened") failedSession = yield* PubSub.take(events);
      // A failed launch must not leave a session a viewer can relaunch past the budget.
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(7);
      browserTestState.contextFailure = null;
      browserTestState.pageSetupFailure = new Error("Target page, context or browser has been closed");
      expect(yield* open.pipe(Effect.result)).toMatchObject({ _tag: "Failure" });
      browserTestState.pageSetupFailure = null;
      // Setup that fails after the page exists must not leave the page or its context open.
      expect(contexts.at(-1)!.close).toHaveBeenCalled();
      expect(contexts.at(-1)!.page.isClosed()).toBe(true);
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(7);
      expect((yield* open).available).toBe(true);
      expect(yield* open.pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(
        yield* broker
          .invoke<PreviewAutomationStatus>({
            scope,
            tabId: PreviewTabId.make(failedSession.tabId),
            operation: "open",
            input: { show: false },
          })
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "PreviewAutomationTabNotFoundError" });
      const browser = yield* ServerBrowser.ServerBrowser;
      expect(
        yield* browser.attachViewer(viewerInput(failedSession.tabId, false)).pipe(Effect.flip),
      ).toMatchObject({ _tag: "ServerBrowserTabNotFoundError" });
      yield* broker.invoke({ scope, tabId, operation: "close", input: {} });
      expect((yield* open).available).toBe(true);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(status.tabs).toHaveLength(8);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a full server takes back the slot of the longest idle agent tab nobody views", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const now = vi.spyOn(Date, "now").mockReturnValue(0);
      yield* Effect.addFinalizer(() => Effect.sync(() => now.mockRestore()));
      const open = (providerSessionId: string) => {
        browserTestState.desktopRendersNext = true;
        return broker.invoke<PreviewAutomationStatus>({
          scope: asSession(providerSessionId),
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        });
      };
      const opened: Array<string> = [];
      for (let index = 0; index < 32; index++) {
        now.mockReturnValue(index);
        opened.push((yield* open(`agent-${Math.floor(index / 8)}`)).tabId!);
      }

      now.mockReturnValue(100);
      yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-observer"),
        operation: "status",
        tabId: PreviewTabId.make(opened[0]!),
        input: {},
      });

      // Inside the idle window every desktop tab keeps its slot.
      now.mockReturnValue(29 * 60 * 1000);
      expect(yield* open("agent-new").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);

      now.mockReturnValue(31 * 60 * 1000);
      // A session at its own limit couldn't use a freed slot, so nothing closes for it.
      expect(yield* open("agent-3").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);
      // Tabs a desktop window shows keep their slots however long they sit idle.
      for (const tabId of opened) shownDesktopTabs.add(tabId);
      expect(yield* open("agent-new").pipe(Effect.flip)).toMatchObject({ reason: "tabLimit" });
      expect(releasedDesktopTabs).toEqual([]);
      shownDesktopTabs.clear();
      shownDesktopTabs.add(opened[1]!);
      desktopConnections[2]!.context.page.beforeUnload = "listen";
      const events = yield* manager.subscribeEvents;
      const releases = yield* Queue.unbounded<string>();
      const recordRelease = (tabId: string) => Queue.offerUnsafe(releases, tabId);
      desktopDetaches.on("release", recordRelease);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => desktopDetaches.off("release", recordRelease)),
      );
      const fresh = yield* open("agent-new");
      expect(fresh.tabId).toBeDefined();
      expect(yield* Queue.take(releases)).toBe(opened[2]);
      expect(desktopConnections[2]!.context.page.unloadEvents).toEqual([
        "beforeunload",
        "pagehide",
        "visibilitychange",
      ]);
      yield* Stream.fromSubscription(events).pipe(
        Stream.filter((event) => event.type === "closed" && event.tabId === opened[2]),
        Stream.runHead,
      );
      expect(releasedDesktopTabs).toEqual([opened[2]]);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId).toSorted()).toEqual(
        [...opened.filter((tabId) => tabId !== opened[2]), fresh.tabId!].toSorted(),
      );

      // A second open must reclaim a different tab while the first page is unloading.
      const closingPage = desktopConnections[3]!.context.page;
      closingPage.beforeUnload = "listen";
      closingPage.unloadGate = Promise.withResolvers<void>();
      const closeRequests = yield* Queue.unbounded<void>();
      const close = manager.close;
      const closeSpy = vi
        .spyOn(manager, "close")
        .mockImplementation((input) =>
          Queue.offer(closeRequests, undefined).pipe(Effect.andThen(close(input))),
        );
      yield* Effect.addFinalizer(() => Effect.sync(() => closeSpy.mockRestore()));
      const firstOpen = yield* open("agent-concurrent").pipe(Effect.forkScoped);
      yield* Queue.take(closeRequests);
      yield* Effect.promise(() => closingPage.pagehideWatched.promise);
      const secondOpen = yield* open("agent-concurrent").pipe(Effect.forkScoped);
      yield* Queue.take(closeRequests);
      closingPage.unloadGate.resolve();
      const concurrent = yield* Effect.all([Fiber.join(firstOpen), Fiber.join(secondOpen)]);
      expect(concurrent.every((status) => status.available)).toBe(true);
      const remaining = (yield* manager.list({ threadId: scope.thread.threadId })).sessions;
      expect(remaining).toHaveLength(32);
      const closedBeforeReturn = yield* Deferred.make<void>();
      const finishClose = yield* Deferred.make<void>();
      let heldClose = false;
      closeSpy.mockImplementation((input) => {
        const hold = !heldClose;
        heldClose = true;
        return close(input).pipe(
          Effect.andThen(
            hold
              ? Deferred.succeed(closedBeforeReturn, undefined).pipe(
                  Effect.andThen(Deferred.await(finishClose)),
                )
              : Effect.void,
          ),
        );
      });
      const reclaimingOpen = yield* open("agent-reclaiming").pipe(Effect.forkScoped);
      yield* Deferred.await(closedBeforeReturn);
      const takingFreedSlot = yield* open("agent-taking-free-slot");
      expect(takingFreedSlot.available).toBe(true);
      yield* Deferred.succeed(finishClose, undefined);
      expect((yield* Fiber.join(reclaimingOpen)).available).toBe(true);
      expect((yield* manager.list({ threadId: scope.thread.threadId })).sessions).toHaveLength(32);
      expect(remaining.some((session) => session.tabId === opened[3])).toBe(false);
      expect(remaining.some((session) => session.tabId === opened[4])).toBe(false);
    }),
  ).pipe(Effect.provide(layer)),
);
