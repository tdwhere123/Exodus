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
  contexts,
  contextRequests,
  desktopConnections,
  desktopDetaches,
  desktopLoadFailures,
  desktopRenders,
  desktopTurns,
  encoderStreams,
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

it.effect(
  "preview_open picks a reported profile by id or name and defaults to the reported one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const broker = yield* Broker.PreviewAutomationBroker;
        const manager = yield* Manager.PreviewManager;
        yield* Effect.yieldNow;
        const reportProfiles = yield* browser.profileReporter;
        yield* reportProfiles({
          profiles: [{ id: "profile-work", name: "Work", kind: "persistent" }],
          defaultProfileId: "profile-work",
        });
        const openWith = (profileId?: string) =>
          broker.invoke<PreviewAutomationStatus>({
            scope,
            operation: "open",
            input: {
              reuseExistingTab: false,
              show: false,
              ...(profileId === undefined ? {} : { profileId }),
            },
          });
        const byDefault = yield* openWith();
        const byName = yield* openWith("WORK");
        const byId = yield* openWith("incognito");
        const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
        const profileOf = (tabId: string | null) =>
          sessions.find((session) => session.tabId === tabId)?.profileId;
        expect(profileOf(byDefault.tabId)).toBe("profile-work");
        expect(profileOf(byName.tabId)).toBe("profile-work");
        expect(profileOf(byId.tabId)).toBe("incognito");
        expect(contextRequests).toEqual([
          { profileId: "profile-work", isolated: false },
          { profileId: "profile-work", isolated: false },
          { profileId: "incognito", isolated: true },
        ]);
        expect(byDefault).toMatchObject({
          defaultProfileId: "profile-work",
          profiles: [
            { id: "default", name: "Default" },
            { id: "incognito", name: "Incognito", incognito: true },
            { id: "profile-work", name: "Work" },
          ],
        });
        const unknown = yield* openWith("Personal").pipe(Effect.flip);
        expect(unknown).toMatchObject({
          _tag: "PreviewAutomationExecutionError",
          reason:
            'No browser profile is named "Personal". Use one of: Default (id default), Incognito (id incognito), Work (id profile-work).',
        });
      }),
    ).pipe(Effect.provide(layer)),
);

// Holds the next profile save at its temp-file cleanup, after the rename, until released.
const gateSaveCleanup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cleanupStarted = yield* Deferred.make<void>();
  const releaseCleanup = yield* Deferred.make<void>();
  let paused = false;
  return {
    cleanupStarted,
    releaseCleanup,
    pauseNext: () => {
      paused = true;
    },
    fs: FileSystem.FileSystem.of({
      ...fs,
      remove: (target, options) =>
        fs.remove(target, options).pipe(
          Effect.tap(() => {
            if (!paused) return Effect.void;
            paused = false;
            return Deferred.succeed(cleanupStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseCleanup)),
            );
          }),
        ),
    }),
  };
});

it.effect(
  "an agent opens a reported profile after a restart, before any client reports again",
  () =>
    Effect.gen(function* () {
      const gate = yield* gateSaveCleanup;
      const persistent = (name: string) =>
        ({ id: `profile-${name.toLowerCase()}`, name, kind: "persistent" }) as const;
      // Together the two clients report more profiles than one report may hold.
      const fromA = [
        persistent("Work"),
        ...Array.from({ length: 12 }, (_, n) => persistent(`A${n}`)),
      ];
      const fromB = [
        persistent("Shared"),
        ...Array.from({ length: 12 }, (_, n) => persistent(`B${n}`)),
      ];
      yield* Effect.gen(function* () {
        const browser = yield* ServerBrowser.ServerBrowser;
        const clientA = yield* Scope.make();
        const reportFromA = yield* browser.profileReporter.pipe(
          Effect.provideService(Scope.Scope, clientA),
        );
        const reportFromB = yield* browser.profileReporter;
        const reportFromC = yield* browser.profileReporter;
        yield* reportFromA({ profiles: fromA, defaultProfileId: "profile-work" });
        gate.pauseNext();
        const savingB = yield* reportFromB({
          profiles: fromB,
          defaultProfileId: "profile-shared",
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        // A save that ends without reaching the gate fails the test instead of hanging it.
        yield* Effect.raceFirst(
          Deferred.await(gate.cleanupStarted),
          Fiber.join(savingB).pipe(
            Effect.andThen(Effect.die("save finished before the cleanup gate")),
          ),
        );
        // C's save waits behind B's while the client that reported Work disconnects, as at shutdown.
        const savingC = yield* reportFromC({
          profiles: [],
          defaultProfileId: "profile-shared",
        }).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Scope.close(clientA, Exit.void);
        yield* Deferred.succeed(gate.releaseCleanup, undefined);
        yield* Fiber.join(savingB);
        yield* Fiber.join(savingC);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.fresh(ServerBrowser.layer).pipe(
            Layer.provide(Layer.succeed(FileSystem.FileSystem, gate.fs)),
          ),
        ),
      );

      const restarted = yield* Effect.gen(function* () {
        const broker = yield* Broker.PreviewAutomationBroker;
        yield* ServerBrowser.ServerBrowser;
        yield* Effect.yieldNow;
        return yield* broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: "Work" },
        });
      }).pipe(Effect.provide(Layer.fresh(ServerBrowser.layer)));

      expect(contextRequests).toEqual([{ profileId: "profile-work", isolated: false }]);
      expect(restarted.tabs).toMatchObject([{ profileId: "profile-work" }]);
      expect(restarted).toMatchObject({
        defaultProfileId: "profile-shared",
        profiles: [
          { id: "default", name: "Default" },
          { id: "incognito", name: "Incognito", incognito: true },
          ...[...fromA, ...fromB].map(({ id, name }) => ({ id, name })),
        ],
      });
    }).pipe(Effect.provide(browserTestDependencies)),
);

it.effect("warns at startup about a saved profile catalog it cannot read or decode", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const savedPath = path.join(stateDir, "server-browser", "reported-profiles.json");
    const startupWarnings = (saved: "missing" | "empty" | "invalid" | "unreadable") =>
      Effect.gen(function* () {
        const messages: string[] = [];
        yield* fs.remove(savedPath, { recursive: true, force: true });
        yield* fs.makeDirectory(path.dirname(savedPath), { recursive: true });
        if (saved === "empty") yield* fs.writeFileString(savedPath, "");
        if (saved === "invalid") yield* fs.writeFileString(savedPath, "{");
        if (saved === "unreadable") yield* fs.makeDirectory(savedPath);
        const logger = Logger.make(({ message }) => {
          messages.push(String(message));
        });
        yield* ServerBrowser.ServerBrowser.pipe(
          Effect.provide(
            Layer.fresh(ServerBrowser.layer).pipe(
              Layer.provide(Logger.layer([logger], { mergeWithExisting: false })),
            ),
          ),
        );
        return messages.filter((message) => message.includes("saved browser profiles"));
      });

    expect(yield* startupWarnings("missing")).toEqual([]);
    expect(yield* startupWarnings("empty")).toEqual([]);
    expect(yield* startupWarnings("invalid")).toEqual([
      expect.stringContaining("ignoring invalid saved browser profiles"),
    ]);
    expect(yield* startupWarnings("unreadable")).toEqual([
      expect.stringContaining("failed to read saved browser profiles"),
    ]);
  }).pipe(Effect.provide(browserTestDependencies)),
);

it.effect("a report interrupted while an earlier save holds the lock is still saved", () =>
  Effect.gen(function* () {
    const gate = yield* gateSaveCleanup;
    const work = { id: "profile-work", name: "Work", kind: "persistent" } as const;
    const late = { id: "profile-late", name: "Late", kind: "persistent" } as const;
    yield* Effect.gen(function* () {
      const report = yield* (yield* ServerBrowser.ServerBrowser).profileReporter;
      gate.pauseNext();
      const saving = yield* report({ profiles: [work], defaultProfileId: "profile-work" }).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* Effect.raceFirst(
        Deferred.await(gate.cleanupStarted),
        Fiber.join(saving).pipe(
          Effect.andThen(Effect.die("save finished before the cleanup gate")),
        ),
      );
      // The client disconnects while its report waits for the save in progress.
      const waiting = yield* report({
        profiles: [work, late],
        defaultProfileId: "profile-late",
      }).pipe(Effect.forkScoped({ startImmediately: true }));
      waiting.interruptUnsafe();
      yield* Deferred.succeed(gate.releaseCleanup, undefined);
      yield* Fiber.join(saving);
      yield* Fiber.await(waiting);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.fresh(ServerBrowser.layer).pipe(
          Layer.provide(Layer.succeed(FileSystem.FileSystem, gate.fs)),
        ),
      ),
    );

    const restarted = yield* Effect.gen(function* () {
      const broker = yield* Broker.PreviewAutomationBroker;
      yield* ServerBrowser.ServerBrowser;
      yield* Effect.yieldNow;
      return yield* broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { reuseExistingTab: false, show: false, profileId: "Late" },
      });
    }).pipe(Effect.provide(Layer.fresh(ServerBrowser.layer)));

    expect(restarted).toMatchObject({
      defaultProfileId: "profile-late",
      tabs: [{ profileId: "profile-late" }],
    });
  }).pipe(Effect.provide(browserTestDependencies)),
);

it.effect("profiles reported by one client survive another client's report", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { browser, broker } = yield* ready;
      contextRequests.length = 0;
      const work = { id: "profile-work", name: "Work", kind: "persistent" } as const;
      const shared = { id: "profile-shared", name: "Shared", kind: "persistent" } as const;
      const openWork = () =>
        broker.invoke<PreviewAutomationStatus>({
          scope,
          operation: "open",
          input: { reuseExistingTab: false, show: false, profileId: work.id },
        });
      const reportFromA = yield* browser.profileReporter;
      const clientB = yield* Scope.make();
      const reportFromB = yield* browser.profileReporter.pipe(
        Effect.provideService(Scope.Scope, clientB),
      );
      yield* reportFromA({ profiles: [work, shared], defaultProfileId: work.id });
      yield* reportFromB({ profiles: [shared], defaultProfileId: shared.id });
      expect(yield* openWork()).toMatchObject({
        defaultProfileId: shared.id,
        profiles: [
          { id: "default", name: "Default" },
          { id: "incognito", name: "Incognito", incognito: true },
          { id: work.id, name: work.name },
          { id: shared.id, name: shared.name },
        ],
      });
      expect(contextRequests).toEqual([{ profileId: work.id, isolated: false }]);
      yield* Scope.close(clientB, Exit.void);
      expect(yield* openWork()).toMatchObject({ defaultProfileId: work.id });
      yield* reportFromA({ profiles: [shared], defaultProfileId: shared.id });
      const removed = yield* openWork().pipe(Effect.flip);
      expect(removed).toMatchObject({
        _tag: "PreviewAutomationExecutionError",
        reason:
          'No browser profile is named "profile-work". Use one of: Default (id default), Incognito (id incognito), Shared (id profile-shared).',
      });
    }),
  ).pipe(Effect.provide(layer)),
);

