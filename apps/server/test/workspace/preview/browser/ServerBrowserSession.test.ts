import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Playwright download mocks perform real file operations outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { it } from "@effect/vitest";
import {
  PreviewTabId,
  type BrowserRecordingFrameRate,
  type PreviewAutomationLoadError,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationStatus,
} from "@exodus/contracts/workspace";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { beforeEach, expect, vi } from "vite-plus/test";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ServerEnvironment from "../../../../src/host/connection/endpoints/ServerEnvironment.ts";
import * as Broker from "../../../../src/workspace/preview/session/PreviewAutomationBroker.ts";
import * as DesktopChannel from "../../../../src/workspace/preview/browser/DesktopBrowserChannel.ts";
import * as Manager from "../../../../src/workspace/preview/session/Manager.ts";
import * as PreviewAgentActivity from "../../../../src/workspace/preview/session/PreviewAgentActivity.ts";
import * as ServerBrowser from "../../../../src/workspace/preview/browser/ServerBrowser.ts";
import * as PreviewBrowser from "../../../../src/workspace/preview/browser/PreviewBrowser.ts";

vi.mock("../../../../src/workspace/preview/browser/ServerBrowserContexts.ts", () =>
  import("./ServerBrowserHarness.ts"),
);

import {
  asSession,
  browserTestDependencies,
  browserTestState,
  certificateError,
  contexts,
  contextRequests,
  dataUrl,
  desktopConnections,
  desktopDetaches,
  desktopLoadFailures,
  desktopTabs,
  desktopRenders,
  desktopTurns,
  encoderStreams,
  fileChooserElement,
  makeContext,
  makeFrame,
  releasedDesktopTabs,
  resetServerBrowserFixture,
  scope,
  shownDesktopTabs,
  stallViewer,
  testThread,
  viewerInput,
  viewportSizes,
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

const openDesktopViewer = Effect.gen(function* () {
  const browser = yield* ServerBrowser.ServerBrowser;
  const manager = yield* Manager.PreviewManager;
  browserTestState.desktopRendersNext = true;
  const { tabId } = yield* manager.open({ threadId: scope.thread.threadId, runtime: "server" });
  const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
  const context = desktopConnections[0]!.context;
  const cdp = context.sessions[0]!;
  const resize = (width: number, height: number) => {
    Object.assign(context.cssViewport, { width, height });
    return Effect.promise(() => cdp.emitAsync("Page.frameResized"));
  };
  return { tabId, viewer, context, cdp, resize };
});

it.effect("tells the desktop once per thread when its agent turns start and end", () =>
  Effect.gen(function* () {
    yield* ServerBrowser.ServerBrowser;
    const activity = yield* PreviewAgentActivity.PreviewAgentActivity;
    const threadId = scope.thread.threadId;
    const turns = yield* Queue.unbounded<readonly [string, boolean]>();
    const record = (id: string, active: boolean) => Queue.offerUnsafe(turns, [id, active]);
    desktopTurns.on("turn", record);
    yield* Effect.addFinalizer(() => Effect.sync(() => desktopTurns.off("turn", record)));
    const endFirst = yield* activity.begin(threadId);
    // An overlapping turn on the same thread neither starts nor ends focus on its own.
    const endSecond = yield* activity.begin(threadId);
    expect(yield* Queue.take(turns)).toEqual([threadId, true]);
    yield* endFirst;
    yield* endFirst;
    expect(yield* activity.active(threadId)).toBe(true);
    yield* endSecond;
    expect(yield* Queue.take(turns)).toEqual([threadId, false]);
    expect(yield* Queue.size(turns)).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("preview_open reports its navigation timeout instead of the request budget", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      browserTestState.initialNavigation = async () => {
        throw Object.assign(new Error("page.goto: Timeout 15000ms exceeded."), {
          name: "TimeoutError",
        });
      };

      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: {
            url: "http://localhost:1337/",
            reuseExistingTab: false,
            show: false,
          },
        })
        .pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "PreviewAutomationTimeoutError",
        timeoutMs: 15_000,
      });
      expect(error.message).toBe("Preview automation open timed out after 15000ms.");
      // The failed open returned no tabId, so its tab must not linger and block later opens.
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toEqual([tabId]);
      expect(contexts[1]!.page.close).toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a desktop status answers with the last viewport while the renderer cannot measure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      browserTestState.desktopRendersNext = true;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url: "https://example.com/", reuseExistingTab: false, show: false },
      });
      const measuring = Promise.withResolvers<void>();
      browserTestState.desktopSizeAnswer = () => {
        measuring.resolve();
        return new Promise(() => {});
      };
      // A resize makes the next status measure again.
      yield* Effect.promise(() =>
        desktopConnections[0]!.context.sessions[0]!.emitAsync("Page.frameResized"),
      );

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const result = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          tabId: opened.tabId!,
          operation: "status",
          input: {},
        })
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => measuring.promise);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(250));
      const status = yield* Fiber.join(result);

      expect(status.viewport).toEqual({ width: 1920, height: 1080 });
    }),
  ).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers())), Effect.provide(layer)),
);

it.effect.each([
  { name: "an agent navigate", message: null },
  { name: "a viewer navigate", message: { type: "navigate", url: "http://localhost:5173/next" } },
  { name: "a viewer Back", message: { type: "history", delta: -1 } },
  { name: "a viewer Forward", message: { type: "history", delta: 1 } },
  { name: "a viewer Reload", message: { type: "reload" } },
  { name: "a viewer hard reload", message: { type: "reload", ignoreCache: true } },
])("$name stops a page script that never yields before it navigates", ({ message }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      const viewer = message ? yield* browser.attachViewer(viewerInput(tabId, true)) : null;
      if (viewer) yield* viewer.input({ type: "takeControl" });
      const { page, sessions } = contexts[0]!;
      // As in Chrome: the hung renderer answers nothing, and a terminate reaches it only while
      // no navigation is pending.
      let stopped = false;
      const probed = Promise.withResolvers<void>();
      const navigatedAfterStop: Array<boolean> = [];
      for (const cdp of sessions) {
        const send = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation((method, input) => {
          if (
            method === "Runtime.evaluate" &&
            (input as { expression: string }).expression === "0"
          ) {
            probed.resolve();
            return new Promise(() => {});
          }
          if (method === "Runtime.terminateExecution") stopped = true;
          if (method === "Page.reload") navigatedAfterStop.push(stopped);
          return send(method, input);
        });
      }
      const goto = page.goto.getMockImplementation()!;
      page.goto.mockImplementation(async (next, options) => {
        navigatedAfterStop.push(stopped);
        return goto(next, options);
      });
      for (const method of ["goBack", "goForward", "reload"] as const) {
        page[method].mockImplementation(async () => {
          navigatedAfterStop.push(stopped);
        });
      }

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const result = yield* (
        viewer
          ? viewer.input(message)
          : broker.invoke<PreviewAutomationStatus>({
              scope,
              tabId,
              operation: "navigate",
              input: { url: "http://localhost:5173/next", timeoutMs: 5_000 },
            })
      ).pipe(Effect.forkScoped);
      const probing = yield* Effect.raceFirst(
        Effect.promise(() => probed.promise).pipe(Effect.as(true)),
        Fiber.await(result).pipe(Effect.as(false)),
      );
      if (probing) yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1_000));
      yield* Fiber.join(result);

      expect(navigatedAfterStop).toEqual([true]);
    }),
  ).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers())), Effect.provide(layer)),
);

it.live("navigate fails when the page never commits within its timeout", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      contexts[0]!.page.goto.mockImplementation(async () => {
        throw Object.assign(new Error("page.goto: Timeout 4000ms exceeded."), {
          name: "TimeoutError",
        });
      });

      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "navigate",
          input: { url: "http://10.255.255.1/", timeoutMs: 4_000 },
        })
        .pipe(Effect.flip);

      expect(error).toMatchObject({ _tag: "PreviewAutomationTimeoutError", timeoutMs: 4_000 });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each(["desktop" as const, undefined])(
  "explicit desktop targets ($0 runtime) fail without creating a server tab",
  (runtime) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const manager = yield* Manager.PreviewManager;
        const desktop = yield* manager.open({
          threadId: scope.thread.threadId,
          url: "https://example.com/original",
          ...(runtime === undefined ? {} : { runtime }),
        });
        const before = yield* manager.list({ threadId: scope.thread.threadId });
        const error = yield* broker
          .invoke<PreviewAutomationStatus>({
            scope,
            tabId: PreviewTabId.make(desktop.tabId),
            operation: "open",
            input: { url: "https://example.com/replacement", open: true },
          })
          .pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "PreviewAutomationExecutionError" });
        expect(error.message).toContain("desktop runtime");
        expect(error.message).toContain("cannot control");
        expect(yield* manager.list({ threadId: scope.thread.threadId })).toEqual(before);
        expect(contexts).toHaveLength(1);
        const reused = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { open: false },
        });
        expect(reused.tabId).toBe(tabId);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a tab the desktop does not draw is marked headless, so the desktop streams it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      browserTestState.desktopRendersNext = true;
      const desktopTab = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      const headlessOf = (id: string | null) =>
        sessions.find((session) => session.tabId === id)?.headless;

      expect(headlessOf(tabId)).toBe(true);
      expect(headlessOf(desktopTab.tabId)).toBeUndefined();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a server started without the desktop browser channel marks its tabs headless", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });

      expect(sessions.find((session) => session.tabId === tabId)?.headless).toBe(true);
    }),
  ).pipe(
    // A WSL-only desktop starts its backend without the browser fds.
    Effect.provide(
      ServerBrowser.layer.pipe(
        Layer.provide(DesktopChannel.layer),
        Layer.provideMerge(browserTestDependencies),
      ),
    ),
  ),
);

it.effect("an agent's tab the reloaded desktop dropped goes back to the desktop", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const threadId = scope.thread.threadId;
      browserTestState.desktopRendersNext = true;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url: "https://example.com/?t=1", reuseExistingTab: false, open: false },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      // The renderer reloads on another thread: its webview goes, and it only mounts this
      // thread's tabs again once a preview event for the thread reaches it.
      yield* Effect.promise(() => browserTestState.desktopDetachReady.promise);
      browserTestState.desktopAttachesLate = true;
      desktopTabs.delete(tabId);
      desktopDetaches.emit("detach", { threadId, tabId });
      yield* Effect.promise(() => browserTestState.desktopReleased.promise);
      // It is still reloading when the agent's call arrives, so it misses the first event.
      yield* Effect.gen(function* () {
        yield* Effect.promise(() => browserTestState.desktopAttachWaiting.promise);
        const events = yield* manager.subscribeEvents;
        const nextForThread = Effect.gen(function* () {
          let event = yield* PubSub.take(events);
          while (event.threadId !== threadId) event = yield* PubSub.take(events);
        });
        yield* nextForThread;
        yield* nextForThread;
        desktopTabs.add(tabId);
        desktopDetaches.emit("attach", { threadId, tabId });
      }).pipe(Effect.forkScoped);

      const evaluating = yield* broker
        .invoke({
          scope,
          tabId,
          operation: "evaluate",
          input: { expression: "navigator.userAgent" },
        })
        .pipe(Effect.forkScoped);
      yield* Effect.raceFirst(
        Fiber.join(evaluating),
        Effect.promise(() => browserTestState.desktopAttachWaiting.promise).pipe(
          Effect.andThen(TestClock.adjust("10 seconds")),
          Effect.andThen(Fiber.join(evaluating)),
        ),
      );
      const { sessions } = yield* manager.list({ threadId });

      expect(sessions.find((session) => session.tabId === tabId)?.headless).toBeUndefined();
      expect(desktopConnections).toHaveLength(2);
    }),
  ).pipe(Effect.provide(layer)),
);

// Playwright emulates a light color scheme on every page it attaches to.
it.effect("a desktop tab left on the system appearance clears Playwright's light emulation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { context } = yield* openDesktopViewer;

      expect(context.page.emulateMedia).toHaveBeenCalledWith({ colorScheme: null });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a desktop page that loaded before the server attached reports its loaded title", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      browserTestState.desktopRendersNext = true;
      browserTestState.desktopPageUrl = "https://example.com/loaded";
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { url: browserTestState.desktopPageUrl, reuseExistingTab: false, show: false },
      });
      let event = yield* PubSub.take(events);
      while (event.type !== "navigated" || event.tabId !== opened.tabId) {
        event = yield* PubSub.take(events);
      }

      expect(event.snapshot.navStatus).toEqual({
        _tag: "Success",
        url: "https://example.com/loaded",
        title: "test page",
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each(["none", "during", "after-fragment", "same-url"])(
  "Stop settles an initial navigation with its request event $0",
  (requestTiming) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { browser, broker } = yield* ready;
        const manager = yield* Manager.PreviewManager;
        const events = yield* manager.subscribeEvents;
        const started = Promise.withResolvers<void>();
        const committed = Promise.withResolvers<void>();
        browserTestState.initialNavigation = () => {
          started.resolve();
          return committed.promise;
        };
        yield* Effect.addFinalizer(() => Effect.sync(() => committed.resolve()));
        const { tabId } = yield* manager.open({
          threadId: scope.thread.threadId,
          runtime: "server",
          url:
            requestTiming === "after-fragment"
              ? "https://example.com/pending#section"
              : "https://example.com/pending",
        });
        const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
        yield* Effect.promise(() => started.promise);
        const page = contexts.at(-1)!.page;
        const request = {
          url: () => "https://example.com/pending",
          method: () => "GET",
          isNavigationRequest: () => true,
          frame: () => page,
          failure: () => ({ errorText: "net::ERR_ABORTED" }),
        };
        const cdp = contexts.at(-1)!.sessions.at(-1)!;
        const send = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation(async (operation, input) => {
          if (operation === "Page.stopLoading") {
            committed.reject(new Error("net::ERR_ABORTED"));
            if (requestTiming === "during") page.emit("request", request);
          }
          return send(operation, input);
        });
        yield* viewer.input({ type: "stopLoading" });
        const stopped = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(stopped.loading).toBe(false);
        let settled = yield* PubSub.take(events);
        while (
          settled.type !== "navigated" ||
          settled.tabId !== tabId ||
          settled.snapshot.navStatus._tag !== "Idle"
        ) {
          settled = yield* PubSub.take(events);
        }
        const corrected = requestTiming === "same-url";
        using timeout = vi.spyOn(globalThis, "setTimeout");
        if (corrected) {
          page.goto.mockImplementationOnce(async () => {
            page.emit("request", request);
          });
          yield* viewer.input({ type: "navigate", url: request.url() });
        } else if (requestTiming !== "none") {
          if (requestTiming === "after-fragment") page.emit("request", request);
          page.emit("requestfailed", request);
        }
        const status = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          tabId,
          operation: "status",
          input: {},
        });
        expect(status.loading).toBe(corrected);
        expect(timeout).not.toHaveBeenCalledWith(expect.any(Function), 5_000);
        if (!corrected) {
          const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
          expect(sessions.find((session) => session.tabId === tabId)?.navStatus).toEqual({
            _tag: "Idle",
          });
        }
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect.each([
  {
    method: "goto" as const,
    message: { type: "navigate", url: "http://10.255.255.1/" },
    abortEvent: "before",
  },
  { method: "goBack" as const, message: { type: "history", delta: -1 }, abortEvent: "before" },
  { method: "goForward" as const, message: { type: "history", delta: 1 }, abortEvent: "before" },
  { method: "reload" as const, message: { type: "reload" }, abortEvent: "after" },
  { method: "reload" as const, message: { type: "reload" }, abortEvent: "none" },
  ...["before", "after", "none"].map((abortEvent) => ({
    method: "goto" as const,
    message: { type: "navigate", url: "http://10.255.255.1/" },
    abortEvent,
    blank: true,
  })),
])("viewer $method Stop settles ($abortEvent, blank=$blank)", (testCase) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { method, message, abortEvent } = testCase;
      const blank = "blank" in testCase;
      const { browser, broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      yield* viewer.input({ type: "takeControl" });
      const started = Promise.withResolvers<void>();
      const committed = Promise.withResolvers<void>();
      const page = contexts[0]!.page;
      page[method].mockImplementationOnce(() => {
        started.resolve();
        return committed.promise;
      });
      const navigation = yield* viewer.input(message).pipe(Effect.forkScoped);
      yield* Effect.promise(() => started.promise);
      const cdp = contexts[0]!.sessions.at(-1)!;
      const send = cdp.send.getMockImplementation()!;
      const request = {
        url: () => "https://example.com/pending",
        method: () => "GET",
        isNavigationRequest: () => true,
        frame: () => page,
        failure: () => ({ errorText: "net::ERR_ABORTED" }),
      };
      const typed = Promise.withResolvers<void>();
      let cancelled = false;
      cdp.send.mockImplementation(async (operation, input) => {
        if (operation === "Input.insertText") typed.resolve();
        if (operation === "Page.stopLoading") {
          cancelled = true;
          committed.reject(new Error("net::ERR_ABORTED"));
          if (abortEvent === "before") page.emit("requestfailed", request);
        }
        return send(operation, input);
      });
      const correction = yield* Effect.gen(function* () {
        if (!blank) yield* viewer.input({ type: "navigate", url: "http://localhost:5173/fixed" });
        yield* viewer.input({ type: "text", text: "hello" });
      }).pipe(Effect.forkScoped);
      yield* Effect.addFinalizer(() => Effect.sync(() => committed.resolve()));
      // The text reaches the page while the first navigation is still uncommitted.
      yield* Effect.promise(() => typed.promise);
      expect(page.goto).toHaveBeenLastCalledWith(
        blank ? "http://10.255.255.1/" : "http://localhost:5173/fixed",
        expect.objectContaining({ waitUntil: "commit" }),
      );
      expect(contexts[0]!.sessions.at(-1)!.send).toHaveBeenCalledWith("Input.insertText", {
        text: "hello",
      });
      page.emit("request", request);
      let loadingEvent = yield* PubSub.take(events);
      while (
        loadingEvent.type !== "navigated" ||
        loadingEvent.snapshot.navStatus._tag !== "Loading"
      ) {
        loadingEvent = yield* PubSub.take(events);
      }
      const reader = yield* browser.attachViewer(viewerInput(tabId, false));
      yield* reader.input({ type: "stopLoading" });
      expect(cancelled).toBe(false);
      if (abortEvent === "none" && !blank) committed.resolve();
      yield* viewer.input({ type: "stopLoading" });
      expect(cancelled).toBe(true);
      using timeout = vi.spyOn(globalThis, "setTimeout");
      if (abortEvent === "after") page.emit("requestfailed", request);
      expect(timeout).not.toHaveBeenCalledWith(expect.any(Function), 5_000);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "status",
        input: {},
      });
      expect(status.loading).toBe(false);
      const expectedStatus = blank ? "Idle" : "Success";
      let settled = yield* PubSub.take(events);
      while (settled.type !== "navigated" || settled.snapshot.navStatus._tag !== expectedStatus) {
        settled = yield* PubSub.take(events);
      }
      if (blank) {
        const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
        expect(sessions.find((session) => session.tabId === tabId)?.navStatus).toEqual({
          _tag: "Idle",
        });
      }
      if (settled.snapshot.navStatus._tag === "Success")
        expect(settled.snapshot.navStatus.url).toBe("http://localhost:5173/fixed");
      expect(page[method]).toHaveBeenCalledTimes(method === "goto" && !blank ? 2 : 1);
      yield* viewer.input({ type: "releaseControl" });
      yield* Fiber.join(navigation);
      yield* Fiber.join(correction);
    }),
  ).pipe(Effect.provide(layer)),
);

// The fake encoder decodes every frame at 1280x800, so 30 fps hits the bitrate floor.
it.effect("closing a desktop tab during setup unloads its page before disconnecting", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      browserTestState.desktopRendersNext = true;
      const gate = (browserTestState.desktopConnectionGate = Promise.withResolvers<void>());
      const started = (browserTestState.desktopConnectionStarted = Promise.withResolvers<void>());
      yield* Effect.addFinalizer(() => Effect.sync(() => gate.resolve()));
      const opening = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        })
        .pipe(Effect.result, Effect.forkScoped);
      yield* Effect.promise(() => started.promise);
      const { context, browser } = desktopConnections[0]!;
      const page = context.page;
      page.beforeUnload = "listen";
      page.unloadGate = Promise.withResolvers<void>();
      const { sessions } = yield* manager.list({ threadId: testThread.threadId });
      const session = sessions.find((candidate) => !candidate.headless)!;
      const closing = yield* manager
        .close({ threadId: testThread.threadId, tabId: session.tabId })
        .pipe(Effect.forkScoped({ startImmediately: true }));
      expect(page.isClosed()).toBe(false);
      gate.resolve();
      yield* Effect.promise(() =>
        Promise.race([page.pagehideWatched.promise, browserTestState.desktopReleased.promise]),
      );
      expect((yield* manager.list({ threadId: testThread.threadId })).sessions).toEqual(
        expect.arrayContaining([expect.objectContaining({ tabId: session.tabId })]),
      );
      page.unloadGate.resolve();
      yield* Fiber.join(closing);
      expect(yield* Fiber.join(opening)).toMatchObject({ _tag: "Failure" });
      yield* Effect.promise(() => browserTestState.desktopReleased.promise);
      expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
      expect(page.isClosed()).toBe(true);
      expect(browser.close).toHaveBeenCalled();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each(["agent", "client", "all", "concurrent"] as const)(
  "closing a desktop tab waits for unload before removal (%s)",
  (source) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker } = yield* ready;
        const manager = yield* Manager.PreviewManager;
        browserTestState.desktopRendersNext = true;
        const opened = yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, open: false },
        });
        const tabId = PreviewTabId.make(opened.tabId!);
        const { context, browser } = desktopConnections[0]!;
        const page = context.page;
        // The desktop removes the webview once the session closes, dropping an unload in progress.
        const events = yield* manager.subscribeEvents;
        const sessionClosed = Promise.withResolvers<void>();
        yield* Effect.gen(function* () {
          while ((yield* PubSub.take(events)).type !== "closed");
          page.removed = true;
          sessionClosed.resolve();
        }).pipe(Effect.forkScoped);
        page.beforeUnload = "listen";
        page.unloadGate = Promise.withResolvers<void>();
        const close = () => manager.close({ threadId: testThread.threadId, tabId });
        const closing = yield* (
          source === "agent"
            ? broker.invoke({ scope, tabId, operation: "close", input: {} })
            : source === "all"
              ? manager.close({ threadId: testThread.threadId })
              : source === "concurrent"
                ? Effect.all([close(), close()], { concurrency: "unbounded", discard: true })
                : close()
        ).pipe(Effect.forkScoped);
        // The page finishes unloading once the server listens for it, or too late if it never does.
        yield* Effect.promise(() =>
          Promise.race([page.pagehideWatched.promise, sessionClosed.promise]),
        );
        expect(browser.close).not.toHaveBeenCalled();
        const openedDuringClose =
          source === "all"
            ? yield* manager.open({ threadId: testThread.threadId, runtime: "server" })
            : undefined;
        page.unloadGate.resolve();
        yield* Fiber.join(closing);
        yield* Effect.promise(() => browserTestState.desktopReleased.promise);
        expect(page.unloadEvents).toEqual(["beforeunload", "pagehide", "visibilitychange"]);
        expect(browser.close).toHaveBeenCalledTimes(1);
        if (openedDuringClose) {
          const remaining = yield* manager.list({ threadId: testThread.threadId });
          expect(remaining.sessions.map((session) => session.tabId)).toContain(
            openedDuringClose.tabId,
          );
        }
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect(
  "desktop viewers get the page's CSS size and keep the last one a read cannot measure",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        // Each page size read waits here for its answer.
        const reads = yield* Queue.unbounded<PromiseWithResolvers<Record<string, unknown>>>();
        const deferReads = () => {
          browserTestState.desktopSizeAnswer = () => {
            const read = Promise.withResolvers<Record<string, unknown>>();
            Queue.offerUnsafe(reads, read);
            return read.promise;
          };
        };
        deferReads();
        const { viewer, cdp, context } = yield* openDesktopViewer;
        const answer = (width: number, height: number) => ({
          result: { value: { width, height } },
        });
        const resized = () => cdp.emitAsync("Page.frameResized");
        // The read on attach never answers and gives up with no size to send.
        const blocked = yield* Queue.take(reads);
        yield* TestClock.adjust("1 second");
        // The next page load measures again.
        browserTestState.desktopSizeAnswer = null;
        yield* Effect.promise(() => cdp.emitAsync("Page.loadEventFired"));
        expect(viewportSizes(yield* Queue.takeAll(viewer.output))).toEqual(["1920x1080"]);
        // While a dialog is open nothing reads. The host closing it clears it, and since
        // closing resizes nothing, the close itself remeasures.
        deferReads();
        context.page.emit("dialog", {
          type: () => "alert",
          message: () => "",
          defaultValue: () => "",
        });
        yield* Effect.promise(resized);
        expect(yield* Queue.size(reads)).toBe(0);
        browserTestState.desktopSizeAnswer = null;
        yield* Effect.promise(() => cdp.emitAsync("Page.javascriptDialogClosed"));
        expect(viewportSizes(yield* Queue.takeAll(viewer.output))).toEqual([
          "1920x1080",
          "1920x1080",
        ]);
        // The late answer, a read a navigation breaks and a hidden webview keep the last size.
        blocked.resolve(answer(100, 100));
        deferReads();
        const navigated = resized();
        (yield* Queue.take(reads)).reject(new Error("Cannot find context with specified id"));
        yield* Effect.promise(() => navigated);
        const hidden = resized();
        (yield* Queue.take(reads)).resolve(answer(0, 0));
        yield* Effect.promise(() => hidden);
        expect(viewportSizes(yield* Queue.takeAll(viewer.output))).toEqual([
          "1920x1080",
          "1920x1080",
        ]);
        // Resizes during a read share one more read, so the newest size arrives last.
        const first = resized();
        const firstRead = yield* Queue.take(reads);
        const burst = Promise.all([resized(), resized()]);
        firstRead.resolve(answer(800, 500));
        (yield* Queue.take(reads)).resolve(answer(1000, 600));
        expect(yield* Queue.size(reads)).toBe(0);
        yield* Effect.promise(() => Promise.all([first, burst]));
        expect(viewportSizes(yield* Queue.takeAll(viewer.output))).toEqual([
          "800x500",
          "1000x600",
          "1000x600",
        ]);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a desktop tab reports the size the desktop draws after a resize", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const failReads = () => Promise.reject(new Error("Cannot find context with specified id"));
      browserTestState.desktopSizeAnswer = failReads;
      browserTestState.desktopRendersNext = true;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      const { context } = desktopConnections.at(-1)!;
      const cdp = context.sessions[0]!;
      const events = yield* manager.subscribeEvents;
      const status = broker
        .invoke<PreviewAutomationStatus>({ scope, tabId, operation: "status", input: {} })
        .pipe(Effect.map((result) => result.viewport));
      // The desktop draws the new size once the session update reaches it.
      const resize = (input: Record<string, unknown>, width: number, height: number) =>
        Effect.gen(function* () {
          const result = yield* broker
            .invoke<PreviewAutomationResizeResult>({ scope, tabId, operation: "resize", input })
            .pipe(Effect.forkScoped);
          let event = yield* PubSub.take(events);
          while (event.type !== "resized" || event.tabId !== tabId) {
            event = yield* PubSub.take(events);
          }
          Object.assign(context.cssViewport, { width, height });
          yield* Effect.promise(() => cdp.emitAsync("Page.frameResized"));
          return (yield* Fiber.join(result)).viewport;
        });

      // A size no read measured after the resize is unknown, never a default or the last one.
      expect(
        yield* resize({ mode: "freeform", width: 900, height: 600 }, 900, 600),
      ).toBeUndefined();
      // A hidden guest takes the new size only while the desktop paints it, which a capture asks for.
      expect(cdp.send).toHaveBeenCalledWith(
        "Page.captureScreenshot",
        expect.objectContaining({ clip: expect.anything() }),
      );
      browserTestState.desktopSizeAnswer = null;
      expect(yield* resize({ mode: "freeform", width: 1280, height: 760 }, 1280, 760)).toEqual({
        width: 1280,
        height: 760,
      });
      browserTestState.desktopSizeAnswer = failReads;
      expect(yield* status).toEqual({ width: 1280, height: 760 });
      expect(
        yield* resize({ mode: "freeform", width: 1000, height: 700 }, 1000, 700),
      ).toBeUndefined();
      browserTestState.desktopSizeAnswer = null;
      // A page can keep another size than the fixed one asked for; both report the page's.
      expect(yield* resize({ mode: "freeform", width: 844, height: 390 }, 560, 760)).toEqual({
        width: 560,
        height: 760,
      });
      expect(yield* status).toEqual({ width: 560, height: 760 });
      const unpainted = Promise.withResolvers<void>();
      browserTestState.heldStill = () => unpainted.promise;
      // Fill asks for no size, so a page that keeps its size without a resize is not undrawn.
      const kept = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "fill" },
        })
        .pipe(Effect.forkScoped);
      let keptEvent = yield* PubSub.take(events);
      while (keptEvent.type !== "resized" || keptEvent.tabId !== tabId) {
        keptEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(kept)).viewport).toEqual({ width: 560, height: 760 });
      // A desktop that never draws the new size, such as a minimized window, fails the resize.
      const undrawn = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "freeform", width: 1440, height: 900 },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      let undrawnEvent = yield* PubSub.take(events);
      while (undrawnEvent.type !== "resized" || undrawnEvent.tabId !== tabId) {
        undrawnEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect(Exit.isFailure(yield* Fiber.join(undrawn))).toBe(true);
      // The same size again still waits for a draw rather than reporting the old size.
      const retried = yield* broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "freeform", width: 1440, height: 900 },
        })
        .pipe(Effect.exit, Effect.forkScoped);
      let retriedEvent = yield* PubSub.take(events);
      while (retriedEvent.type !== "resized" || retriedEvent.tabId !== tabId) {
        retriedEvent = yield* PubSub.take(events);
      }
      yield* TestClock.adjust("1 second");
      expect(Exit.isFailure(yield* Fiber.join(retried))).toBe(true);
      browserTestState.heldStill = null;
      unpainted.resolve();
      expect(yield* resize({ mode: "fill" }, 1234, 700)).toEqual({ width: 1234, height: 700 });
      // No page resize or load since that read, so status answers without reading again.
      let reads = 0;
      browserTestState.desktopSizeAnswer = async () => {
        reads += 1;
        return { result: { value: { width: 1, height: 1 } } };
      };
      expect(yield* status).toEqual({ width: 1234, height: 700 });
      expect(reads).toBe(0);
      // A status during a read waits for it rather than answer the size before it.
      const pending = yield* Queue.unbounded<PromiseWithResolvers<Record<string, unknown>>>();
      const heldAnswer = () => {
        const read = Promise.withResolvers<Record<string, unknown>>();
        Queue.offerUnsafe(pending, read);
        return read.promise;
      };
      browserTestState.desktopSizeAnswer = heldAnswer;
      const answer = (width: number, height: number) => ({ result: { value: { width, height } } });
      const refill = broker
        .invoke<PreviewAutomationResizeResult>({
          scope,
          tabId,
          operation: "resize",
          input: { mode: "fill" },
        })
        .pipe(
          Effect.map((result) => result.viewport),
          Effect.forkScoped,
        );
      // Status reads the URL just before it picks the size.
      const url = context.page.url();
      using urlRead = vi.spyOn(context.page, "url");
      const startStatus = Effect.gen(function* () {
        const started = Promise.withResolvers<void>();
        urlRead.mockImplementationOnce(() => {
          started.resolve();
          return url;
        });
        const fiber = yield* Effect.forkScoped(status);
        yield* Effect.promise(() => started.promise);
        return fiber;
      });
      const filled = yield* refill;
      const read = yield* Queue.take(pending);
      const during = yield* startStatus;
      read.resolve(answer(1100, 650));
      expect(yield* Fiber.join(during)).toEqual({ width: 1100, height: 650 });
      expect(yield* Fiber.join(filled)).toEqual({ width: 1100, height: 650 });
      // A page resize during that read makes its answer old: status reads again, and the
      // resize result has no size.
      const outdated = yield* refill;
      const oldRead = yield* Queue.take(pending);
      const later = yield* startStatus;
      yield* Effect.promise(() => cdp.emitAsync("Page.frameResized"));
      browserTestState.desktopSizeAnswer = async () => answer(1000, 600);
      oldRead.resolve(answer(1100, 650));
      expect(yield* Fiber.join(later)).toEqual({ width: 1000, height: 600 });
      expect(yield* Fiber.join(outdated)).toBeUndefined();
      // So does a load during that read, which may have measured the page before it.
      browserTestState.desktopSizeAnswer = heldAnswer;
      const reloaded = yield* refill;
      const pageRead = yield* Queue.take(pending);
      const navigated = yield* startStatus;
      yield* Effect.promise(() => cdp.emitAsync("Page.loadEventFired"));
      browserTestState.desktopSizeAnswer = async () => answer(900, 560);
      pageRead.resolve(answer(1000, 600));
      expect(yield* Fiber.join(navigated)).toEqual({ width: 900, height: 560 });
      expect(yield* Fiber.join(reloaded)).toBeUndefined();
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a stalled desktop viewer still gets its size, control and reconnect", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { tabId, viewer, context, resize } = yield* openDesktopViewer;
      const output =
        viewer.output as unknown as Queue.Queue<ServerBrowser.ServerBrowserViewerOutput>;
      // Ready once the sizes measured on attach and on a first resize both arrived.
      yield* resize(1920, 1080);
      expect(viewportSizes(yield* Queue.takeAll(viewer.output))).toEqual([
        "1920x1080",
        "1920x1080",
      ]);
      yield* Effect.promise(() => browserTestState.desktopDetachReady.promise);
      yield* viewer.input({ type: "takeControl" });
      context.page.emit("filechooser", {
        isMultiple: () => false,
        element: () => fileChooserElement(".csv"),
        setFiles: vi.fn(async () => {}),
      });
      let chooser = yield* Queue.take(viewer.output);
      while (chooser._tag !== "fileChooser") chooser = yield* Queue.take(viewer.output);
      yield* Queue.clear(viewer.output);
      // A resize compacts a full backlog but keeps control, the open picker and
      // one-time notifications in order.
      yield* viewer.input({ type: "takeControl" });
      const notifications: Array<ServerBrowser.ServerBrowserViewerOutput> = [
        { _tag: "fileChooserClosed", id: "chooser-0" },
        { _tag: "popup", tabId: "popup-1" },
        { _tag: "download", id: "download-1", fileName: "report.csv", sizeBytes: 3 },
        { _tag: "clipboard", text: "copied" },
      ];
      for (const item of notifications) Queue.offerUnsafe(output, item);
      let acked = stallViewer(viewer);
      yield* resize(1000, 600);
      expect(yield* Queue.takeAll(viewer.output)).toEqual([
        chooser,
        ...notifications,
        expect.objectContaining({ _tag: "control", controller: "you" }),
        { _tag: "viewport", width: 1000, height: 600 },
      ]);
      yield* acked;
      // A control change keeps only the newest size.
      yield* resize(900, 500);
      yield* resize(1200, 700);
      acked = stallViewer(viewer);
      yield* viewer.input({ type: "releaseControl" });
      expect(yield* Queue.takeAll(viewer.output)).toEqual([
        expect.objectContaining({ _tag: "control", controller: "unclaimed" }),
        { _tag: "viewport", width: 1200, height: 700 },
      ]);
      yield* acked;
      // Notifications that no longer fit go oldest first, never the size.
      let copies = 0;
      while (Queue.offerUnsafe(output, { _tag: "clipboard", text: `copy ${copies}` })) copies++;
      yield* resize(1000, 600);
      const compacted = yield* Queue.takeAll(viewer.output);
      expect(compacted.at(0)).toEqual({ _tag: "clipboard", text: "copy 1" });
      expect(compacted.at(-1)).toEqual({ _tag: "viewport", width: 1000, height: 600 });
      // The desktop takes the page back; a resize after it cannot bury the reconnect.
      acked = stallViewer(viewer);
      desktopDetaches.emit("detach", { threadId: scope.thread.threadId, tabId });
      yield* Effect.promise(() => browserTestState.desktopReleased.promise);
      yield* resize(1000, 600);
      expect(yield* Queue.takeAll(viewer.output)).toEqual([{ _tag: "reconnect" }]);
      yield* acked;
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("the tab the desktop shows is visible and picked for agents without a tab", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      const openDesktopTab = Effect.fn("openDesktopTab")(function* (url: string) {
        browserTestState.desktopRendersNext = true;
        const opened = yield* manager.open({
          threadId: scope.thread.threadId,
          url,
          runtime: "server",
        });
        const tabId = PreviewTabId.make(opened.tabId);
        yield* broker.invoke({ scope, tabId, operation: "status", input: {} });
        return tabId;
      });
      const recentTab = yield* openDesktopTab("http://localhost:5173/recent");
      const shownTab = yield* openDesktopTab("http://localhost:5173/shown");
      // Opened first and used last, so recency or insertion order alone picks it.
      yield* broker.invoke({ scope, tabId: recentTab, operation: "status", input: {} });

      shownDesktopTabs.add(shownTab);
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "status",
        input: {},
      });
      expect(status).toMatchObject({
        tabId: shownTab,
        visible: true,
        tabs: [
          expect.objectContaining({ tabId: recentTab, visible: false }),
          expect.objectContaining({ tabId: shownTab, visible: true }),
        ],
      });
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open reports a tab it shows as visible once the client attaches", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* Effect.yieldNow;
      // Like a real client, the stream attaches asynchronously after the reveal request arrives.
      yield* Effect.gen(function* () {
        let event;
        do event = yield* PubSub.take(events);
        while (event.type !== "navigated" || !event.snapshot.revealRequest);
        yield* browser.attachViewer(viewerInput(event.tabId, false)).pipe(Effect.forkScoped);
      }).pipe(Effect.forkScoped);

      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, open: true },
      });

      expect(opened.visible).toBe(true);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open reports a hidden desktop tab it reveals as visible", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* ServerBrowser.ServerBrowser;
      const events = yield* manager.subscribeEvents;
      yield* Effect.yieldNow;
      browserTestState.desktopRendersNext = true;
      const created = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, open: false },
      });
      const tabId = PreviewTabId.make(created.tabId!);
      expect(created.visible).toBe(false);
      // Like the desktop renderer, the docked panel reports the tab shown after the reveal arrives.
      yield* Effect.gen(function* () {
        let event;
        do event = yield* PubSub.take(events);
        while (event.type !== "navigated" || !event.snapshot.revealRequest);
        // The report crosses the client, the desktop main process and its pipe, so it lands a task later.
        yield* Effect.yieldNow;
        yield* Effect.sync(() => shownDesktopTabs.add(tabId));
      }).pipe(Effect.forkScoped);

      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        tabId,
        operation: "open",
        input: { open: true },
      });

      expect(opened.visible).toBe(true);
      expect(opened.tabs).toEqual([expect.objectContaining({ tabId, visible: true })]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a session's own tab stays its default while other sessions' tabs are listed", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const other = yield* broker.invoke<PreviewAutomationStatus>({
        scope: asSession("agent-b"),
        operation: "open",
        input: { reuseExistingTab: false, show: false },
      });
      const status = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
      });
      expect(status.tabId).toBe(tabId);
      expect(status.tabs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tabId, owner: "agent", ownedByCaller: true }),
          expect.objectContaining({ tabId: other.tabId, owner: "agent", ownedByCaller: false }),
        ]),
      );
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("preview_open rejects a desktop navigation that failed before automation attached", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      const manager = yield* Manager.PreviewManager;
      const channel = yield* DesktopChannel.DesktopBrowserChannel;
      browserTestState.desktopRendersNext = true;
      browserTestState.desktopPageUrl = "chrome-error://chromewebdata/";
      const failure = {
        ...certificateError,
        url: "https://user:secret@device.local/?token=private#fragment",
      };
      using _failure = vi.spyOn(channel, "loadFailure").mockReturnValue(failure);
      const error = yield* broker
        .invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { url: failure.url, reuseExistingTab: false, open: false },
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        reason: `Navigation to ${certificateError.url} failed: ${certificateError.description}`,
      });
      expect(JSON.stringify(error)).not.toMatch(/secret|private|fragment/);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      expect(sessions.map((session) => session.tabId)).toEqual([tabId]);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("reports a desktop tab's load failure from before the server connected", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      const manager = yield* Manager.PreviewManager;
      yield* Effect.yieldNow;
      browserTestState.desktopRendersNext = true;
      const opened = yield* manager.open({ threadId: scope.thread.threadId, runtime: "server" });
      desktopLoadFailures.set(opened.tabId, certificateError);
      yield* browser.attachViewer(viewerInput(opened.tabId, false));
      const page = desktopConnections[0]!.context.page;
      page.url = () => "chrome-error://chromewebdata/";
      const status = () =>
        broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "status",
          input: {},
          tabId: PreviewTabId.make(opened.tabId),
        });
      const snapshot = () =>
        broker.invoke<PreviewAutomationSnapshot>({
          scope,
          operation: "snapshot",
          input: {},
          tabId: PreviewTabId.make(opened.tabId),
        });
      expect(yield* status()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });
      expect(yield* snapshot()).toMatchObject({
        url: certificateError.url,
        loadError: certificateError,
      });
      desktopLoadFailures.set(opened.tabId, { ...certificateError, url: dataUrl });
      expect((yield* status()).loadError?.url).toBe("data:text/html,…");
      // A navigation the server sees supersedes it, even before the error page goes.
      page.emit("request", {
        url: () => "https://device.local/retry",
        isNavigationRequest: () => true,
        frame: () => page,
      });
      expect(yield* status()).not.toHaveProperty("loadError");
      expect(yield* snapshot()).not.toHaveProperty("loadError");
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect("a popup opens in its opener's appearance", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      yield* Effect.yieldNow;
      const opened = yield* manager.open({
        threadId: scope.thread.threadId,
        runtime: "server",
        colorScheme: "dark",
      });
      yield* browser.attachViewer(viewerInput(opened.tabId, true));
      const events = yield* manager.subscribeEvents;
      contexts[0]!.page.emit("popup", makeContext().page);
      let event = yield* PubSub.take(events);
      while (event.type !== "opened") event = yield* PubSub.take(events);
      expect(event.snapshot.colorScheme).toBe("dark");
    }),
  ).pipe(Effect.provide(layer)),
);

it.live("a page's title change without navigation reaches its session", () =>
  Effect.gen(function* () {
    const native = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (browser) => Effect.promise(() => browser.close()),
    );
    const context = yield* Effect.promise(() => native.newContext());
    yield* Effect.promise(() =>
      context.route("**/*", (route) =>
        route.fulfill({ contentType: "text/html", body: "<title>Original</title>" }),
      ),
    );
    let watched = Promise.withResolvers<void>();
    const newSession = context.newCDPSession.bind(context);
    vi.spyOn(context, "newCDPSession").mockImplementation(async (page) => {
      const cdp = await newSession(page);
      const send = cdp.send.bind(cdp);
      vi.spyOn(cdp, "send").mockImplementation((...args) => {
        const result = send(...args);
        if (
          args[0] === "Runtime.evaluate" &&
          args[1] &&
          "awaitPromise" in args[1] &&
          args[1].awaitPromise
        ) {
          void send("Runtime.evaluate", { expression: "0" }).then(
            () => watched.resolve(),
            // The browser can close while the last probe is pending.
            () => undefined,
          );
        }
        return result;
      });
      return cdp;
    });
    browserTestState.realContextOverride = context;
    yield* Effect.gen(function* () {
      yield* ServerBrowser.ServerBrowser;
      const manager = yield* Manager.PreviewManager;
      const events = yield* manager.subscribeEvents;
      yield* manager.open({
        threadId: testThread.threadId,
        runtime: "server",
        url: "https://fixture.test/",
      });
      const successes: Array<{ title: string; url: string; back: boolean; forward: boolean }> = [];
      const navigatedTo = Effect.fn(function* (title: string) {
        for (;;) {
          const event = yield* PubSub.take(events);
          if (event.type !== "navigated") continue;
          const { navStatus } = event.snapshot;
          if (navStatus._tag === "Success") {
            successes.push({
              title: navStatus.title,
              url: navStatus.url,
              back: event.snapshot.canGoBack,
              forward: event.snapshot.canGoForward,
            });
            if (navStatus.title === title) return navStatus;
          }
        }
      });
      expect((yield* navigatedTo("Original"))._tag).toBe("Success");
      const page = context.pages()[0]!;
      yield* Effect.promise(() => watched.promise);
      watched = Promise.withResolvers<void>();
      yield* Effect.promise(() =>
        page.evaluate("document.head.replaceWith(document.head.cloneNode(true))"),
      );
      for (const title of ["Replaced", "Updated", "Final"]) {
        if (title === "Final")
          yield* Effect.promise(() =>
            page.evaluate(
              "document.documentElement.replaceWith(document.documentElement.cloneNode(true))",
            ),
          );
        yield* Effect.promise(() =>
          page.evaluate(
            `document.title = ${JSON.stringify(title)}; ${title === "Updated" ? "history.pushState({}, '', '/next')" : ""}`,
          ),
        );
        expect(yield* navigatedTo(title)).toEqual({
          _tag: "Success",
          url: title === "Replaced" ? "https://fixture.test/" : "https://fixture.test/next",
          title,
        });
        yield* Effect.promise(() => watched.promise);
        watched = Promise.withResolvers<void>();
      }
      expect(successes.filter(({ title }) => title === "Updated")).toEqual([
        { title: "Updated", url: "https://fixture.test/next", back: true, forward: false },
      ]);
      yield* Effect.promise(() =>
        context.route("**/drawing.svg", (route) =>
          route.fulfill({
            contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg"><title>Drawing</title></svg>',
          }),
        ),
      );
      yield* Effect.promise(() => page.goto("https://fixture.test/drawing.svg"));
      yield* navigatedTo("Drawing");
      yield* Effect.promise(() => watched.promise);
      yield* Effect.promise(() =>
        page.evaluate("document.querySelector('title').textContent = 'Renamed drawing'"),
      );
      expect(yield* navigatedTo("Renamed drawing")).toEqual({
        _tag: "Success",
        url: "https://fixture.test/drawing.svg",
        title: "Renamed drawing",
      });
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped),
);
