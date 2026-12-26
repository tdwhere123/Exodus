// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - Playwright callbacks run outside the Effect runtime.
// Screencasts ignore emulated device scale; real 2x keeps captures sharp.
// --disable-gpu uses cheaper software compositing while preserving SwiftShader WebGL.
import {
  DEFAULT_BROWSER_RECORDING_FRAME_RATE,
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  type PreviewClearProfileError,
} from "@exodus/contracts/workspace";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { AgentScope, agentScopeLauncherScript } from "@exodus/shared/AgentScope";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { resolveRootCliCommand } from "../../../platform/lifecycle/invocation.ts";
import * as ServerEnvironment from "../../../host/connection/endpoints/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../session/PreviewAutomationBroker.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import * as PreviewAgentActivity from "../session/PreviewAgentActivity.ts";
import * as PreviewManager from "../session/Manager.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import * as PreviewBrowserHost from "./PreviewBrowserHost.ts";
import { ServerBrowserContexts } from "./ServerBrowserContexts.ts";
import { installAutomation } from "./host/ServerBrowserAutomation.ts";
import { ServerBrowserRuntime } from "./host/ServerBrowserRuntime.ts";
import { installSession } from "./host/ServerBrowserSession.ts";
import {
  IDLE_SWEEP_INTERVAL,
  SERVER_HOST_CLIENT_ID,
  ServerBrowserLaunchError,
  ServerBrowserTabNotFoundError,
  tabKey,
  type ProfileReporter,
  type ServerBrowserViewer,
  type ServerBrowserViewerOutput,
} from "./host/ServerBrowserTab.ts";
import { installView } from "./host/ServerBrowserView.ts";
import { installDownloads } from "./ServerBrowserDownloads.ts";
import { installInput } from "./ServerBrowserInput.ts";
import { installProfiles } from "./ServerBrowserProfiles.ts";
import { installScreencast } from "./ServerBrowserScreencast.ts";
import { installTabs } from "./ServerBrowserTabs.ts";

export {
  ServerBrowserLaunchError,
  ServerBrowserTabNotFoundError,
  type ProfileReporter,
  type ServerBrowserViewer,
  type ServerBrowserViewerOutput,
};

export class ServerBrowser extends Context.Service<
  ServerBrowser,
  {
    readonly attachViewer: (input: {
      readonly threadId: string;
      readonly tabId: string;
      readonly maxWidth: number;
      readonly maxHeight: number;
      readonly quality: number;
      readonly canOperate: boolean;
    }) => Effect.Effect<
      ServerBrowserViewer,
      ServerBrowserTabNotFoundError | ServerBrowserLaunchError,
      Scope.Scope
    >;

    readonly answerFileChooser: (input: {
      readonly threadId: string;
      readonly tabId: string;
      readonly chooserId: string;
      readonly files: ReadonlyArray<{
        readonly name: string;
        readonly mimeType: string;
        readonly buffer: Buffer;
      }>;
    }) => Effect.Effect<boolean>;
    readonly openDownload: (input: {
      readonly threadId: string;
      readonly tabId: string;
      readonly downloadId: string;
    }) => Effect.Effect<Option.Option<{ readonly path: string; readonly fileName: string }>>;

    readonly clearProfile: (profileId: string) => Effect.Effect<void, PreviewClearProfileError>;

    readonly profileReporter: Effect.Effect<ProfileReporter, never, Scope.Scope>;
  }
>()("@exodus/server/workspace/preview/browser/ServerBrowser") {}

const HOST_RECONNECT_DELAY = "1 second";

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const host = { platform: yield* HostProcess.Platform, arch: yield* HostProcess.Architecture };
  const manager = yield* PreviewManager.PreviewManager;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const previewBrowser = yield* PreviewBrowser.PreviewBrowser;
  const desktopChannel = yield* DesktopBrowserChannel.DesktopBrowserChannel;
  const agentTurns = yield* (yield* PreviewAgentActivity.PreviewAgentActivity).changes;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const runSyncExit = Effect.runSyncExitWith(yield* Effect.context<never>());
  const launchServices = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>();
  const setupCommand = yield* resolveRootCliCommand(PreviewBrowserHost.SETUP_SUBCOMMAND, [
    "--base-dir",
    config.baseDir,
  ]);
  const agentScope = yield* AgentScope;
  const launchersDir = NodePath.join(config.stateDir, "server-browser", "launchers");

  const rt = new ServerBrowserRuntime({
    config,
    host,
    manager,
    broker,
    environment,
    previewBrowser,
    desktopChannel,
    agentScope,
    runFork,
    runPromise,
    runSyncExit,
    setupCommand,
    recordingFrameRate: DEFAULT_BROWSER_RECORDING_FRAME_RATE,
    contexts: new ServerBrowserContexts({
      profilesDir: NodePath.join(config.stateDir, "server-browser", "profiles"),
      idleBrowserMs: 5 * 60_000,
      executable: () => runPromise(previewBrowser.executable),
      chrome: { version: PreviewBrowser.VERSION, platform: host.platform },
      launcher: async (executable) => {
        const launch = await runPromise(
          agentScope.wrap({ command: executable, args: [], name: "preview-browser" }),
        );
        if (launch.command === executable) return undefined;
        await NodeFSP.mkdir(launchersDir, { recursive: true });
        const launcher = NodePath.join(launchersDir, NodeCrypto.randomUUID());
        await NodeFSP.writeFile(launcher, agentScopeLauncherScript(launch), { mode: 0o700 });
        return { path: launcher, release: () => NodeFSP.rm(launcher, { force: true }) };
      },
      diagnose: (executable, cause) =>
        Effect.runPromiseWith(launchServices)(
          PreviewBrowserHost.diagnoseLaunchFailure({
            executable,
            setupCommand,
            output: /sandboxing failed/i.test(String(cause))
              ? PreviewBrowserHost.NO_SANDBOX_SIGNATURE
              : "",
          }),
        ),
      onContextClose: (context) => {
        for (const tab of rt.tabs.values()) {
          if (tab.page.context() === context) rt.dropTab(tab, true);
        }
      },
    }),
  });

  installView(rt);
  installTabs(rt);
  yield* installSession(rt);
  yield* installDownloads(rt);
  yield* installProfiles(rt);
  installInput(rt);
  installScreencast(rt);
  installAutomation(rt);

  const managerEvents = yield* manager.subscribeEvents;
  yield* Stream.fromSubscription(managerEvents).pipe(
    Stream.runForEach(rt.mirrorManagerEvent),
    Effect.forkScoped,
  );
  if (
    !PreviewBrowserHost.sandboxDisabled(yield* HostProcess.Environment) &&
    (yield* PreviewBrowserHost.sandboxBlocked)
  ) {
    yield* Effect.logWarning(
      `This host blocks the sandbox T3's browser runs in, so browser tabs and HTML previews will not start. Run \`${setupCommand}\` once to allow it.`,
    );
  }

  yield* desktopChannel.detached.pipe(
    Stream.runForEach((key) =>
      Effect.sync(() => {
        const tab = rt.tabs.get(tabKey(key.threadId, key.tabId));
        if (tab?.desktop) rt.dropTab(tab, false);
      }),
    ),
    Effect.forkScoped,
  );
  yield* desktopChannel.nativeControlRequests.pipe(
    Stream.runForEach((request) =>
      Effect.gen(function* () {
        const key = tabKey(request.threadId, request.tabId);
        let tab = rt.tabs.get(key);
        if (!tab) {
          const { sessions } = yield* manager.list({ threadId: ThreadId.make(request.threadId) });
          const snapshot = sessions.find((session) => session.tabId === request.tabId);
          if (snapshot) tab = yield* Effect.promise(() => rt.ensureTab(snapshot));
        }
        if (!tab?.desktop || !(yield* desktopChannel.isAttached(request))) {
          yield* desktopChannel.replyNativeControl(request, "denied");
          return;
        }
        const current = tab;
        const owner = "desktop-native";
        const phase = yield* Effect.tryPromise({
          try: async () => {
            const handoff = request.active
              ? current.control.take(owner)
              : current.control.controller === null
                ? current.control.system(async () => {})
                : current.control.release(owner);
            rt.broadcastControl(current);
            await handoff;
            return request.active
              ? current.control.controller === owner
                ? ("human" as const)
                : ("denied" as const)
              : current.control.controller === null
                ? ("agent" as const)
                : ("denied" as const);
          },
          catch: () => "denied" as const,
        }).pipe(Effect.orElseSucceed(() => "denied" as const));
        yield* desktopChannel.replyNativeControl(request, phase);
      }).pipe(
        Effect.catchCause(() => desktopChannel.replyNativeControl(request, "denied")),
        // A draining tab must not postpone another tab's control reservation.
        Effect.forkScoped,
      ),
    ),
    Effect.forkScoped,
  );
  yield* Stream.fromSubscription(agentTurns).pipe(
    Stream.runForEach((change) => desktopChannel.turn(change.threadId, change.active)),
    Effect.forkScoped,
  );
  yield* desktopChannel.attached.pipe(
    Stream.runForEach((key) =>
      Effect.gen(function* () {
        if (rt.tabs.has(tabKey(key.threadId, key.tabId))) return;
        const { sessions } = yield* manager.list({ threadId: ThreadId.make(key.threadId) });
        const snapshot = sessions.find(
          (session) => session.tabId === key.tabId && session.runtime === "server",
        );
        if (snapshot) yield* Effect.promise(() => rt.ensureTab(snapshot).catch(constVoid));
      }).pipe(Effect.ignore),
    ),
    Effect.forkScoped,
  );
  yield* Effect.sync(rt.closeIdleAgentTabs).pipe(
    Effect.repeat(Schedule.spaced(IDLE_SWEEP_INTERVAL)),
    Effect.forkScoped,
  );
  const environmentId = yield* environment.getEnvironmentId;
  const hostSession = broker
    .connect(
      {
        clientId: SERVER_HOST_CLIENT_ID,
        environmentId,
        supportedOperations: [...PREVIEW_AUTOMATION_SERVER_OPERATIONS],
      },
      { preferred: true },
    )
    .pipe(
      Effect.flatMap((events) =>
        events.pipe(
          Stream.runForEach((event) => {
            if (event.type === "connected") {
              rt.hostConnectionId = event.connectionId;
              return Effect.sync(rt.reportLiveTabs);
            }
            return rt
              .handleRequest(event.connectionId, event.request)
              .pipe(Effect.forkScoped, Effect.asVoid);
          }),
        ),
      ),
    );
  yield* hostSession.pipe(
    Effect.exit,
    Effect.andThen(Effect.sleep(HOST_RECONNECT_DELAY)),
    Effect.forever,
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      await rt.contexts.close();
    }),
  );

  return ServerBrowser.of({
    attachViewer: rt.attachViewer,
    clearProfile: rt.clearProfile,
    profileReporter: rt.profileReporter,
    openDownload: rt.openDownload,
    answerFileChooser: rt.answerFileChooser,
  });
});

export const layer = Layer.effect(ServerBrowser, make);
