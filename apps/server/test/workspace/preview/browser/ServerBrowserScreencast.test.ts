import * as NodeVM from "node:vm";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Playwright download mocks perform real file operations outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";

import { it } from "@effect/vitest";
import {
  PreviewTabId,
  type PreviewAutomationSnapshot,
  type PreviewAutomationStatus,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { type Page } from "playwright-core";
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
  contexts,
  makeContext,
  resetServerBrowserFixture,
  scope,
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

it.effect("recordings ack screencast frames without waiting for the encoder to decode them", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { broker, tabId } = yield* ready;
      yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
      const session = contexts[0]!.sessions.find((candidate) =>
        candidate.send.mock.calls.some(([method]) => method === "Page.startScreencast"),
      )!;
      const gate = Promise.withResolvers<void>();
      browserTestState.decodeGate = gate;
      yield* Effect.addFinalizer(() => Effect.sync(() => gate.resolve()));
      for (const sessionId of [1, 2, 3]) {
        session.emit("Page.screencastFrame", {
          data: Buffer.from(`frame ${sessionId}`).toString("base64"),
          sessionId,
          metadata: { deviceWidth: 1280 },
        });
      }
      expect(
        session.send.mock.calls.filter(([method]) => method === "Page.screencastFrameAck"),
      ).toHaveLength(3);
    }),
  ).pipe(Effect.provide(layer)),
);

it.effect.each([{ truncated: false }, { truncated: true }])(
  "saves a large recording as a binary download and removes its staged file (truncated: $truncated)",
  ({ truncated }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const fs = yield* FileSystem.FileSystem;
        const bytes = 8 * 1024 * 1024;
        const payload = Buffer.alloc(bytes, 0x5a);
        let stagedPath: string | undefined;
        const download = Promise.withResolvers<{ saveAs: (path: string) => Promise<void> }>();
        const sandbox = NodeVM.createContext({
          __t3Recorder: {
            frame: async () => true,
            stop: async () => ({ mimeType: "video/webm", count: 1, bytes }),
            chunk: async () => {
              throw new Error("Large recording used Base64 export");
            },
            download: () =>
              download.resolve({
                saveAs: async (path) => {
                  stagedPath = path;
                  await NodeFSP.writeFile(path, truncated ? payload.subarray(1) : payload);
                },
              }),
          },
        });
        browserTestState.encoderPageOverride = {
          ...makeContext().page,
          evaluate: async (script: string | ((arg: unknown) => unknown), arg?: unknown) =>
            typeof script === "function"
              ? NodeVM.runInContext(`(${script.toString()})`, sandbox)(arg)
              : undefined,
          waitForEvent: () => download.promise,
        } as unknown as Page;

        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });
        const stop = broker.invoke<{ path: string; sizeBytes: number }>({
          scope,
          tabId,
          operation: "recordingStop",
          input: {},
        });
        if (truncated) {
          expect(yield* stop.pipe(Effect.flip)).toMatchObject({
            _tag: "PreviewAutomationExecutionError",
          });
        } else {
          const artifact = yield* stop;
          expect(artifact.sizeBytes).toBe(bytes);
          expect(Buffer.from(yield* fs.readFile(artifact.path)).equals(payload)).toBe(true);
        }
        expect(stagedPath).toBeDefined();
        expect(yield* fs.exists(stagedPath!)).toBe(false);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect.each([
  { refreshFails: false, expected: "final frame" },
  { refreshFails: true, expected: "frame" },
])(
  "saves the last page state when stopping a recording ($refreshFails)",
  ({ refreshFails, expected }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const { broker, tabId } = yield* ready;
        const fs = yield* FileSystem.FileSystem;
        yield* broker.invoke({ scope, tabId, operation: "recordingStart", input: {} });

        const cdp = contexts[0]!.sessions[0]!;
        const send = cdp.send.getMockImplementation()!;
        cdp.send.mockImplementation((method, input) => {
          if (method !== "Page.captureScreenshot") return send(method, input);
          return refreshFails
            ? Promise.reject(new Error("Page cannot capture a frame"))
            : Promise.resolve({ data: Buffer.from("final frame").toString("base64") });
        });
        const artifact = yield* broker.invoke<{ path: string }>({
          scope,
          tabId,
          operation: "recordingStop",
          input: {},
        });
        expect(yield* fs.readFileString(artifact.path)).toBe(expected);
      }),
    ).pipe(Effect.provide(layer)),
);

it.effect("a first still that never returns does not stall the tab's later captures", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker, tabId } = yield* ready;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
      const capturing = Promise.withResolvers<void>();
      const stuck = Promise.withResolvers<void>();
      browserTestState.heldStill = () => {
        browserTestState.heldStill = null;
        capturing.resolve();
        return stuck.promise;
      };
      yield* Effect.addFinalizer(() => Effect.sync(() => stuck.resolve()));
      yield* browser.attachViewer(viewerInput(tabId, true));
      yield* Effect.promise(() => capturing.promise);
      const snapshotting = yield* broker
        .invoke<PreviewAutomationSnapshot>({ scope, tabId, operation: "snapshot", input: {} })
        .pipe(Effect.forkScoped);
      yield* Effect.promise(() => vi.advanceTimersByTimeAsync(2_000));
      const snapshot = yield* Fiber.join(snapshotting);
      expect(snapshot.accessibilityTree).toContain("delete");
      const second = yield* browser.attachViewer(viewerInput(tabId, false));
      const frame = yield* Stream.fromQueue(second.output).pipe(
        Stream.filter((output) => output._tag === "frame"),
        Stream.runHead,
      );
      expect(Option.isSome(frame)).toBe(true);
    }),
  ).pipe(Effect.provide(layer)),
);
