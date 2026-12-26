import { it } from "@effect/vitest";
import { PreviewTabId, type PreviewAutomationStatus } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { beforeEach, expect, vi } from "vite-plus/test";
import * as Broker from "../../../../src/workspace/preview/session/PreviewAutomationBroker.ts";
import * as ServerBrowser from "../../../../src/workspace/preview/browser/ServerBrowser.ts";

vi.mock(
  "../../../../src/workspace/preview/browser/ServerBrowserContexts.ts",
  () => import("./ServerBrowserHarness.ts"),
);
import {
  browserTestDependencies,
  browserTestState,
  desktopConnections,
  desktopDetaches,
  resetServerBrowserFixture,
  scope,
  viewerInput,
} from "./ServerBrowserHarness.ts";

const layer = ServerBrowser.layer.pipe(Layer.provideMerge(browserTestDependencies));
beforeEach(resetServerBrowserFixture);

it.effect(
  "native takeover invalidates queued automation and only an explicit hand-back lets it resume",
  () =>
    Effect.gen(function* () {
      const browser = yield* ServerBrowser.ServerBrowser;
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* Effect.yieldNow;
      browserTestState.desktopRendersNext = true;
      const opened = yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, open: false },
      });
      const tabId = PreviewTabId.make(opened.tabId!);
      const viewer = yield* browser.attachViewer(viewerInput(tabId, true));
      const controls = yield* Queue.unbounded<string>();
      yield* Stream.fromQueue(viewer.output).pipe(
        Stream.runForEach((event) =>
          event._tag === "control" ? Queue.offer(controls, event.controller) : Effect.void,
        ),
        Effect.forkScoped,
      );
      const page = desktopConnections.at(-1)!.context.page;
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      yield* Effect.addFinalizer(() => Effect.sync(() => finish.resolve()));
      page.goto.mockImplementationOnce(async () => {
        entered.resolve();
        await finish.promise;
      });
      const navigate = (path: string) =>
        broker.invoke({
          scope,
          tabId,
          operation: "navigate",
          input: { url: `http://localhost/${path}` },
        });
      const running = yield* navigate("running").pipe(Effect.forkChild({ startImmediately: true }));
      yield* Effect.promise(() => entered.promise);
      const queued = yield* navigate("stale").pipe(
        Effect.result,
        Effect.forkChild({ startImmediately: true }),
      );
      const replies = yield* Queue.unbounded<{ phase: string }>();
      const reply = (value: { phase: string }) => Queue.offerUnsafe(replies, value);
      desktopDetaches.on("nativeReply", reply);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          desktopDetaches.off("nativeReply", reply);
        }),
      );
      const request = {
        type: "nativeControl",
        threadId: scope.thread.threadId,
        tabId,
        requestId: "take",
        active: true,
      };
      desktopDetaches.emit("nativeControl", request);
      let control: string;
      do {
        control = yield* Queue.take(controls);
      } while (control !== "another-viewer");
      expect(Queue.sizeUnsafe(replies)).toBe(0);
      finish.resolve();
      yield* Fiber.join(running);
      expect((yield* Fiber.join(queued))._tag).toBe("Failure");
      expect(yield* Queue.take(replies)).toMatchObject({ phase: "human" });
      expect((yield* navigate("denied").pipe(Effect.result))._tag).toBe("Failure");
      expect(
        page.goto.mock.calls.some(([url]) => url.endsWith("/stale") || url.endsWith("/denied")),
      ).toBe(false);
      desktopDetaches.emit("nativeControl", { ...request, requestId: "release", active: false });
      expect(yield* Queue.take(replies)).toMatchObject({ phase: "agent" });
      yield* navigate("resumed");
      expect(page.goto.mock.calls.some(([url]) => url.endsWith("/resumed"))).toBe(true);
      desktopDetaches.emit("nativeControl", {
        ...request,
        requestId: "release-again",
        active: false,
      });
      expect(yield* Queue.take(replies)).toMatchObject({ phase: "agent" });
      yield* viewer.input({ type: "takeControl" });
      desktopDetaches.emit("nativeControl", {
        ...request,
        requestId: "stale-release",
        active: false,
      });
      expect(yield* Queue.take(replies)).toMatchObject({ phase: "denied" });
      expect((yield* navigate("still-held").pipe(Effect.result))._tag).toBe("Failure");
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
