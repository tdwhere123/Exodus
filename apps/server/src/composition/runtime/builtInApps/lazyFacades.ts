import type { PreviewReportProfilesInput } from "@exodus/contracts/workspace";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import type * as DocumentText from "../../../content/attachment/DocumentText.ts";
import type * as SpeechService from "../../../content/media/speech/engine/SpeechService.ts";
import type * as SpeechModelStore from "../../../content/media/speech/engine/SpeechModelStore.ts";
import type * as CloudSpeech from "../../../content/media/speech/engine/CloudSpeech.ts";
import type * as TtsService from "../../../content/media/speech/tts/TtsService.ts";
import type * as DeviceService from "../../../workspace/device/service/DeviceService.ts";
import type * as TerminalManager from "../../../workspace/terminal/Manager.ts";
import type * as PortScanner from "../../../workspace/preview/session/PortScanner.ts";
import type * as PreviewManager from "../../../workspace/preview/session/Manager.ts";
import type * as PreviewAutomationBroker from "../../../workspace/preview/session/PreviewAutomationBroker.ts";
import type * as PreviewBrowser from "../../../workspace/preview/browser/PreviewBrowser.ts";
import type * as DesktopBrowserChannel from "../../../workspace/preview/browser/DesktopBrowserChannel.ts";
import type * as ServerBrowser from "../../../workspace/preview/browser/ServerBrowser.ts";
import type * as PreviewTunnel from "../../../transport/http/preview/PreviewTunnel.ts";
import type * as KnownWorkspaces from "../../../workspace/files/fs/KnownWorkspaces.ts";
import type * as WorkspaceEntries from "../../../workspace/files/fs/WorkspaceEntries.ts";
import type * as WorkspaceFileSystem from "../../../workspace/files/fs/WorkspaceFileSystem.ts";
import type * as Workflows from "../../../workflow/run/Workflows.ts";
import type * as WorkflowRuntime from "../../../workflow/run/WorkflowRuntime.ts";
import type * as WorkflowForge from "../../../workflow/observation/WorkflowForge.ts";

import { BuiltInAppRegistry, type BuiltInAppRegistryShape } from "./BuiltInAppRegistry.ts";
import { descriptorDocuments, descriptorSpeech, descriptorWorkflow } from "./descriptors.ts";
import {
  createLazyServiceFacade,
  dormantNoOpEffect,
  lazyEffectValue,
  lazyScopedEffectValue,
  makeLazyAppLayer,
  resolveOrStandaloneRegistry,
  serviceTag,
} from "./facadesSupport.ts";

const DocumentTextTag = serviceTag<typeof DocumentText.DocumentText>(
  "@exodus/server/content/attachment/DocumentText",
);
const TtsServiceTag = serviceTag<typeof TtsService.TtsService>(
  "@exodus/server/content/media/speech/tts/TtsService",
);
const SpeechModelStoreTag = serviceTag<typeof SpeechModelStore.SpeechModelStore>(
  "@exodus/server/content/media/speech/engine/SpeechModelStore",
);
const CloudSpeechTag = serviceTag<typeof CloudSpeech.CloudSpeech>(
  "@exodus/server/content/media/speech/engine/CloudSpeech",
);
const SpeechServiceTag = serviceTag<typeof SpeechService.SpeechService>(
  "@exodus/server/content/media/speech/engine/SpeechService",
);
const DeviceServiceTag = serviceTag<typeof DeviceService.DeviceService>(
  "@exodus/server/workspace/device/service/DeviceService",
);
export const TerminalManagerTag = serviceTag<typeof TerminalManager.TerminalManager>(
  "@exodus/server/workspace/terminal/Manager/TerminalManager",
);
const PortDiscoveryTag = serviceTag<typeof PortScanner.PortDiscovery>(
  "@exodus/server/workspace/preview/session/PortScanner/PortDiscovery",
);
const PreviewManagerTag = serviceTag<typeof PreviewManager.PreviewManager>(
  "@exodus/server/workspace/preview/session/Manager/PreviewManager",
);
const PreviewAutomationBrokerTag = serviceTag<
  typeof PreviewAutomationBroker.PreviewAutomationBroker
>("@exodus/server/workspace/preview/session/PreviewAutomationBroker");
const PreviewBrowserTag = serviceTag<typeof PreviewBrowser.PreviewBrowser>(
  "@exodus/server/workspace/preview/browser/PreviewBrowser",
);
const DesktopBrowserChannelTag = serviceTag<typeof DesktopBrowserChannel.DesktopBrowserChannel>(
  "@exodus/server/workspace/preview/browser/DesktopBrowserChannel",
);
const ServerBrowserTag = serviceTag<typeof ServerBrowser.ServerBrowser>(
  "@exodus/server/workspace/preview/browser/ServerBrowser",
);
const PreviewTunnelTag = serviceTag<typeof PreviewTunnel.PreviewTunnel>(
  "@exodus/server/transport/http/preview/PreviewTunnel",
);
const KnownWorkspacesTag = serviceTag<typeof KnownWorkspaces.KnownWorkspaces>(
  "@exodus/server/workspace/files/fs/KnownWorkspaces",
);
const WorkspaceEntriesTag = serviceTag<typeof WorkspaceEntries.WorkspaceEntries>(
  "@exodus/server/workspace/files/fs/WorkspaceEntries",
);
const WorkspaceFileSystemTag = serviceTag<typeof WorkspaceFileSystem.WorkspaceFileSystem>(
  "@exodus/server/workspace/files/fs/WorkspaceFileSystem",
);
export const WorkflowsTag = serviceTag<typeof Workflows.Workflows>(
  "@exodus/server/workflow/run/Workflows",
);
const WorkflowDefinitionsTag = serviceTag<typeof WorkflowRuntime.WorkflowDefinitions>(
  "@exodus/server/workflow/run/WorkflowRuntime/WorkflowDefinitions",
);
const WorkflowForgeTag = serviceTag<typeof WorkflowForge.WorkflowForge>(
  "@exodus/server/workflow/observation/WorkflowForge",
);

export const layerLazyDocumentText = makeLazyAppLayer(
  DocumentTextTag,
  () => [descriptorDocuments],
  (registry) => Effect.succeed(createLazyServiceFacade(registry, "documents", DocumentTextTag, {})),
);

const layerLazyTtsService = makeLazyAppLayer(
  TtsServiceTag,
  () => [descriptorSpeech],
  (registry) =>
    Effect.succeed(
      createLazyServiceFacade(registry, "speech", TtsServiceTag, {
        status: lazyEffectValue(registry, "speech", TtsServiceTag, (svc) => svc.status),
      }),
    ),
);

export const layerLazySpeechRoutes = Layer.effectContext(
  Effect.gen(function* () {
    const registry = yield* BuiltInAppRegistry;
    const modelStore = createLazyServiceFacade(registry, "speech", SpeechModelStoreTag, {});
    const cloudSpeech = createLazyServiceFacade(registry, "speech", CloudSpeechTag, {
      configured: lazyEffectValue(registry, "speech", CloudSpeechTag, (svc) => svc.configured),
      models: lazyEffectValue(registry, "speech", CloudSpeechTag, (svc) => svc.models),
    });
    const speechService = createLazyServiceFacade(registry, "speech", SpeechServiceTag, {
      status: lazyEffectValue(registry, "speech", SpeechServiceTag, (svc) => svc.status),
      prepareModel: lazyEffectValue(
        registry,
        "speech",
        SpeechServiceTag,
        (svc) => svc.prepareModel,
      ),
      startStream: (options) =>
        registry
          .acquireService("speech", SpeechServiceTag)
          .pipe(Effect.flatMap((svc) => svc.startStream(options))),
    });
    return Context.empty().pipe(
      Context.add(SpeechModelStoreTag, modelStore),
      Context.add(CloudSpeechTag, cloudSpeech),
      Context.add(SpeechServiceTag, speechService),
    );
  }),
);

export const layerLazyDeviceService = Layer.effect(
  DeviceServiceTag,
  Effect.gen(function* () {
    const registry = yield* BuiltInAppRegistry;
    return createLazyServiceFacade(registry, "device", DeviceServiceTag, {
      state: lazyEffectValue(registry, "device", DeviceServiceTag, (svc) => svc.state),
      list: lazyEffectValue(registry, "device", DeviceServiceTag, (svc) => svc.list),
      inspect: lazyEffectValue(registry, "device", DeviceServiceTag, (svc) => svc.inspect),
      subscribe: lazyScopedEffectValue(
        registry,
        "device",
        DeviceServiceTag,
        (svc) => svc.subscribe,
      ),
      controlSnapshot: () =>
        Option.match(registry.peekSync("device", DeviceServiceTag), {
          onNone: () => ({ devices: [] }),
          onSome: (svc) => svc.controlSnapshot(),
        }),
      controlChanges: () =>
        registry.streamService("device", DeviceServiceTag, (svc) => svc.controlChanges()),
      sessionsForThread: (threadId) =>
        dormantNoOpEffect(
          registry,
          "device",
          DeviceServiceTag,
          () => Effect.succeed([]),
          (svc) => svc.sessionsForThread(threadId),
        ),
    });
  }),
);

type TerminalManagerSvc = TerminalManager.TerminalManager["Service"];
type TerminalHeldLeaseMethod = "attachStream" | "observeStream" | "resyncStream" | "subscribe";

const withHeldTerminalLease = <K extends TerminalHeldLeaseMethod, E>(
  registry: BuiltInAppRegistryShape,
  method: K,
  start: (
    service: TerminalManagerSvc,
    leaseCleanup: () => void,
    ...args: Parameters<TerminalManagerSvc[K]>
  ) => Effect.Effect<() => void, E>,
) =>
  Effect.fn(`TerminalManager.${method}`)(function* (...args: Parameters<TerminalManagerSvc[K]>) {
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const leaseScope = Scope.makeUnsafe();
        let closed = false;
        const releaseLease = () => {
          if (closed) return;
          closed = true;
          runFork(Scope.close(leaseScope, Exit.void));
        };
        const built = yield* restore(
          registry
            .acquire("terminal")
            .pipe(Effect.orDie, Effect.provideService(Scope.Scope, leaseScope)),
        );
        const service = Context.getUnsafe(built, TerminalManagerTag);
        const exit = yield* Effect.exit(restore(start(service, releaseLease, ...args)));
        if (exit._tag === "Failure") {
          releaseLease();
          return yield* Effect.failCause(exit.cause);
        }
        return () => {
          try {
            exit.value();
          } finally {
            releaseLease();
          }
        };
      }),
    );
  });

export const layerLazyTerminalManager = Layer.effect(
  TerminalManagerTag,
  Effect.gen(function* () {
    const registry = yield* BuiltInAppRegistry;
    const attachOutputStream = (
      input: Parameters<TerminalManager.TerminalManager["Service"]["attachOutputStream"]>[0],
      viewerId: string,
    ) =>
      registry.streamService("terminal", TerminalManagerTag, (svc) =>
        svc.attachOutputStream(input, viewerId),
      );
    const wrapCleanup = (
      registerCleanup: ((stop: () => void) => void) | undefined,
      releaseLease: () => void,
    ) =>
      registerCleanup === undefined
        ? () => releaseLease()
        : (stop: () => void) =>
            registerCleanup(() => {
              try {
                stop();
              } finally {
                releaseLease();
              }
            });

    return createLazyServiceFacade(registry, "terminal", TerminalManagerTag, {
      attachOutputStream,
      attachStream: withHeldTerminalLease(
        registry,
        "attachStream",
        (svc, lease, input, listener, registerCleanup, viewerId) =>
          svc.attachStream(input, listener, wrapCleanup(registerCleanup, lease), viewerId),
      ),
      observeStream: withHeldTerminalLease(
        registry,
        "observeStream",
        (svc, lease, input, listener, registerCleanup) =>
          svc.observeStream(input, listener, wrapCleanup(registerCleanup, lease)),
      ),
      resyncStream: withHeldTerminalLease(
        registry,
        "resyncStream",
        (svc, lease, input, listener, registerCleanup) =>
          svc.resyncStream(input, listener, wrapCleanup(registerCleanup, lease)),
      ),
      subscribe: withHeldTerminalLease(
        registry,
        "subscribe",
        (svc, lease, listener, registerCleanup) =>
          svc.subscribe(listener, wrapCleanup(registerCleanup, lease)),
      ),
      subscribeMetadata: Effect.fn("TerminalManager.subscribeMetadata")(function* (listener) {
        const runFork = Effect.runForkWith(yield* Effect.context<never>());
        const scope = Scope.makeUnsafe();
        const initialSnapshot = yield* Semaphore.make(1);
        let innerStop: (() => void) | undefined;
        let disposed = false;
        let managerPublished = false;
        const stopCurrent = () => {
          if (innerStop !== undefined) {
            innerStop();
            innerStop = undefined;
          }
        };
        const dispose = () => {
          disposed = true;
          stopCurrent();
        };
        yield* Effect.gen(function* () {
          yield* registry
            .observeLifecycle("terminal", {
              onActivate: (ctx) =>
                initialSnapshot.withPermit(
                  Effect.gen(function* () {
                    stopCurrent();
                    if (disposed) return;
                    const svc = Context.getUnsafe(ctx, TerminalManagerTag);
                    const stop = yield* svc.subscribeMetadata((event) =>
                      Effect.suspend(() => (disposed ? Effect.void : listener(event))),
                    );
                    managerPublished = true;
                    if (disposed) stop();
                    else innerStop = stop;
                  }),
                ),
              onDeactivate: () =>
                initialSnapshot.withPermit(
                  Effect.sync(() => {
                    // An eviction may have queued before a newer activation published.
                    if (Option.isNone(registry.peekSync("terminal", TerminalManagerTag))) {
                      stopCurrent();
                    }
                  }),
                ),
            })
            .pipe(Effect.provideService(Scope.Scope, scope));
          // The registered observer supplies the real snapshot when the manager activates.
          // An unopened manager has no sessions; don't initialize it just to report that.
          yield* initialSnapshot.withPermit(
            Effect.suspend(() =>
              !managerPublished && Option.isNone(registry.peekSync("terminal", TerminalManagerTag))
                ? listener({ type: "snapshot", terminals: [] })
                : Effect.void,
            ),
          );
        }).pipe(
          Effect.onError(() =>
            Effect.sync(dispose).pipe(Effect.andThen(Scope.close(scope, Exit.void))),
          ),
        );
        return () => {
          dispose();
          runFork(Scope.close(scope, Exit.void));
        };
      }),
      hasActiveSubprocess: (input) =>
        dormantNoOpEffect(
          registry,
          "terminal",
          TerminalManagerTag,
          () => Effect.succeed(false),
          (svc) => svc.hasActiveSubprocess(input),
        ),
      closeIdle: (input) =>
        dormantNoOpEffect(
          registry,
          "terminal",
          TerminalManagerTag,
          () => Effect.void,
          (svc) => svc.closeIdle(input),
        ),
      closeOnSettle: (input) =>
        dormantNoOpEffect(
          registry,
          "terminal",
          TerminalManagerTag,
          () => Effect.void,
          (svc) => svc.closeOnSettle(input),
        ),
      close: (input) =>
        input.deleteHistory
          ? registry.withService("terminal", TerminalManagerTag, (svc) => svc.close(input))
          : dormantNoOpEffect(
              registry,
              "terminal",
              TerminalManagerTag,
              () => Effect.void,
              (svc) => svc.close(input),
            ),
    });
  }),
);

export const layerLazyPreview = Layer.effectContext(
  Effect.gen(function* () {
    const registry = yield* BuiltInAppRegistry;
    const config = yield* ServerConfig.ServerConfig;
    const scope = yield* Effect.scope;

    // Pi connections can outlive a scanner generation or start before the first one.
    const agents = new Set<{ release: (() => void) | undefined }>();
    const activeWatchers = new Set<
      Parameters<PortScanner.PortDiscovery["Service"]["watchAgentCommandStops"]>[0]
    >();
    const activeWatcherScopes = new Map<
      Parameters<PortScanner.PortDiscovery["Service"]["watchAgentCommandStops"]>[0],
      Scope.Closeable
    >();

    const clearPreviewTracking = Effect.gen(function* () {
      for (const agent of agents) {
        agent.release?.();
        agent.release = undefined;
      }
      for (const watcherScope of activeWatcherScopes.values()) {
        yield* Scope.close(watcherScope, Exit.void);
      }
      activeWatcherScopes.clear();
    });

    yield* registry
      .observeLifecycle("preview", {
        onActivate: Effect.fn("PortDiscovery.onActivate")(function* (ctx) {
          yield* clearPreviewTracking;
          const discovery = Context.getUnsafe(ctx, PortDiscoveryTag);
          for (const agent of agents) {
            agent.release ??= discovery.trackAgent();
          }
          for (const watcher of activeWatchers) {
            const wScope = Scope.makeUnsafe();
            activeWatcherScopes.set(watcher, wScope);
            yield* discovery
              .watchAgentCommandStops(watcher)
              .pipe(Effect.provideService(Scope.Scope, wScope));
          }
        }),
        onDeactivate: () => clearPreviewTracking,
      })
      .pipe(Effect.provideService(Scope.Scope, scope));

    const portDiscovery = createLazyServiceFacade(registry, "preview", PortDiscoveryTag, {
      subscribe: (input, listener) =>
        registry
          .acquireService("preview", PortDiscoveryTag)
          .pipe(Effect.flatMap((svc) => svc.subscribe(input, listener))),
      retain: lazyScopedEffectValue(registry, "preview", PortDiscoveryTag, (svc) => svc.retain),
      trackAgent: () => {
        const active = registry.peekSync("preview", PortDiscoveryTag);
        const agent = { release: Option.isSome(active) ? active.value.trackAgent() : undefined };
        agents.add(agent);
        return () => {
          if (agents.delete(agent)) agent.release?.();
        };
      },
      watchAgentCommandStops: Effect.fn("PortDiscovery.watchAgentCommandStops")(
        function* (watcher) {
          activeWatchers.add(watcher);
          const active = registry.peekSync("preview", PortDiscoveryTag);
          if (Option.isSome(active)) {
            const wScope = Scope.makeUnsafe();
            activeWatcherScopes.set(watcher, wScope);
            yield* active.value
              .watchAgentCommandStops(watcher)
              .pipe(Effect.provideService(Scope.Scope, wScope));
          }
          yield* Effect.addFinalizer(() =>
            Effect.gen(function* () {
              activeWatchers.delete(watcher);
              const existing = activeWatcherScopes.get(watcher);
              if (existing !== undefined) {
                activeWatcherScopes.delete(watcher);
                yield* Scope.close(existing, Exit.void);
              }
            }),
          );
        },
      ),
    });

    const previewManager = createLazyServiceFacade(registry, "preview", PreviewManagerTag, {
      registerBeforeClose: (handler) =>
        registry
          .acquireService("preview", PreviewManagerTag)
          .pipe(Effect.flatMap((svc) => svc.registerBeforeClose(handler))),
      events: registry.streamService("preview", PreviewManagerTag, (svc) => svc.events),
      subscribeEvents: lazyScopedEffectValue(
        registry,
        "preview",
        PreviewManagerTag,
        (svc) => svc.subscribeEvents,
      ),
      close: (input) =>
        dormantNoOpEffect(
          registry,
          "preview",
          PreviewManagerTag,
          () => Effect.void,
          (svc) => svc.close(input),
        ),
    });

    const previewTunnel = createLazyServiceFacade(registry, "preview", PreviewTunnelTag, {
      connect: Effect.fn("PreviewTunnel.connect")(function* (input) {
        const svc = yield* registry.acquireService("preview", PreviewTunnelTag).pipe(Effect.orDie);
        return yield* svc.connect(input);
      }),
      watchTurnedOff: lazyScopedEffectValue(
        registry,
        "preview",
        PreviewTunnelTag,
        (svc) => svc.watchTurnedOff,
      ),
    });

    const previewBrowser = createLazyServiceFacade(registry, "preview", PreviewBrowserTag, {
      executable: lazyEffectValue(registry, "preview", PreviewBrowserTag, (svc) => svc.executable),
      installed: lazyEffectValue(registry, "preview", PreviewBrowserTag, (svc) => svc.installed),
    });

    const automationBroker = createLazyServiceFacade(
      registry,
      "preview",
      PreviewAutomationBrokerTag,
      {
        connect: (host, options) =>
          Effect.succeed(
            registry.streamService("preview", PreviewAutomationBrokerTag, (svc) =>
              Stream.unwrap(svc.connect(host, options)),
            ),
          ),
      },
    );

    const desktopChannelAvailable =
      config.desktopBrowserFd !== undefined && config.desktopBrowserControlFd !== undefined;
    const desktopChannel = createLazyServiceFacade(registry, "preview", DesktopBrowserChannelTag, {
      available: desktopChannelAvailable,
      detached: registry.passiveStream("preview", DesktopBrowserChannelTag, (svc) => svc.detached),
      attached: registry.passiveStream("preview", DesktopBrowserChannelTag, (svc) => svc.attached),
      isShown: (key) =>
        Option.match(registry.peekSync("preview", DesktopBrowserChannelTag), {
          onNone: () => false,
          onSome: (svc) => svc.isShown(key),
        }),
      loadFailure: (key) =>
        Option.match(registry.peekSync("preview", DesktopBrowserChannelTag), {
          onNone: () => undefined,
          onSome: (svc) => svc.loadFailure(key),
        }),
      endpoint: (key) =>
        registry
          .acquireService("preview", DesktopBrowserChannelTag)
          .pipe(Effect.flatMap((svc) => svc.endpoint(key))),
    });

    const serverBrowser = createLazyServiceFacade(registry, "preview", ServerBrowserTag, {
      attachViewer: (input) =>
        registry
          .acquireService("preview", ServerBrowserTag)
          .pipe(Effect.flatMap((svc) => svc.attachViewer(input))),
      profileReporter: Effect.gen(function* () {
        const wsScope = yield* Effect.scope;
        let lastInput: PreviewReportProfilesInput | undefined;
        let reporterScope: Scope.Closeable | undefined;
        let reporter: ((input: PreviewReportProfilesInput) => Effect.Effect<void>) | undefined;
        const clearReporter = Effect.gen(function* () {
          if (reporterScope !== undefined) {
            yield* Scope.close(reporterScope, Exit.void);
            reporterScope = undefined;
            reporter = undefined;
          }
        });
        yield* registry
          .observeLifecycle("preview", {
            onActivate: Effect.fn("ServerBrowser.profileReporter.onActivate")(function* (ctx) {
              yield* clearReporter;
              const nextScope = Scope.makeUnsafe();
              reporterScope = nextScope;
              const browser = Context.getUnsafe(ctx, ServerBrowserTag);
              reporter = yield* browser.profileReporter.pipe(
                Effect.provideService(Scope.Scope, nextScope),
              );
              if (lastInput !== undefined) {
                yield* reporter(lastInput);
              }
            }),
            onDeactivate: () => clearReporter,
          })
          .pipe(Effect.provideService(Scope.Scope, wsScope));
        yield* Effect.addFinalizer(() =>
          reporterScope === undefined ? Effect.void : Scope.close(reporterScope, Exit.void),
        );
        return (input: PreviewReportProfilesInput) =>
          Effect.gen(function* () {
            lastInput = input;
            if (reporter !== undefined) yield* reporter(input);
          });
      }),
    });

    return Context.empty().pipe(
      Context.add(PortDiscoveryTag, portDiscovery),
      Context.add(PreviewManagerTag, previewManager),
      Context.add(PreviewTunnelTag, previewTunnel),
      Context.add(PreviewBrowserTag, previewBrowser),
      Context.add(PreviewAutomationBrokerTag, automationBroker),
      Context.add(DesktopBrowserChannelTag, desktopChannel),
      Context.add(ServerBrowserTag, serverBrowser),
    );
  }),
);

export const layerLazyWorkspaceFiles = Layer.effectContext(
  Effect.gen(function* () {
    const registry = yield* BuiltInAppRegistry;
    const known = createLazyServiceFacade(registry, "workspace-files", KnownWorkspacesTag, {});
    const entries = createLazyServiceFacade(registry, "workspace-files", WorkspaceEntriesTag, {
      refresh: (cwd) =>
        dormantNoOpEffect(
          registry,
          "workspace-files",
          WorkspaceEntriesTag,
          () => Effect.void,
          (svc) => svc.refresh(cwd),
        ),
    });
    const fs = createLazyServiceFacade(registry, "workspace-files", WorkspaceFileSystemTag, {});
    return Context.empty().pipe(
      Context.add(KnownWorkspacesTag, known),
      Context.add(WorkspaceEntriesTag, entries),
      Context.add(WorkspaceFileSystemTag, fs),
    );
  }),
);

export const layerLazyWorkflows = Layer.effectContext(
  Effect.gen(function* () {
    const registry = yield* resolveOrStandaloneRegistry(() => [descriptorWorkflow]);
    const layerScope = yield* Effect.scope;
    const settingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    if (Option.isSome(settingsOpt)) {
      const settingsService = settingsOpt.value;
      const changes = yield* settingsService.subscribeChanges;
      const current = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );

      // The fiber owns both the retry delay and the lease. Each failed attempt
      // releases its scope, and disabling cancels either state without ending the listener.
      let lease: Fiber.Fiber<void> | undefined;
      const syncEnabled = Effect.fn("Workflows.syncEnabled")(function* (
        enabled: boolean,
        ready: Effect.Effect<void> = Effect.void,
      ) {
        if (!enabled) {
          if (lease !== undefined) yield* Fiber.interrupt(lease);
          lease = undefined;
        } else if (lease === undefined || lease.pollUnsafe() !== undefined) {
          lease = yield* registry
            .acquire("workflow")
            .pipe(
              Effect.ensuring(ready),
              Effect.andThen(Effect.never),
              Effect.scoped,
              Effect.retry({ schedule: Schedule.spaced("1 second"), times: 1 }),
              Effect.ignoreCause({ log: true }),
              Effect.forkIn(layerScope),
            );
        }
      });
      if (current?.workflowsEnabled === true) {
        // Preserve startup readiness without waiting on a retry.
        const firstAttempt = yield* Deferred.make<void>();
        yield* syncEnabled(true, Deferred.succeed(firstAttempt, undefined).pipe(Effect.asVoid));
        yield* Deferred.await(firstAttempt);
      }
      yield* changes.pipe(
        Stream.runForEach((next) => syncEnabled(next.workflowsEnabled)),
        Effect.forkIn(layerScope),
      );
    }

    const workflows = createLazyServiceFacade(registry, "workflow", WorkflowsTag, {
      questions: lazyEffectValue(registry, "workflow", WorkflowsTag, (svc) => svc.questions),
      unfinished: lazyEffectValue(registry, "workflow", WorkflowsTag, (svc) => svc.unfinished),
      hooks: lazyEffectValue(registry, "workflow", WorkflowsTag, (svc) => svc.hooks),
      sweep: lazyEffectValue(registry, "workflow", WorkflowsTag, (svc) => svc.sweep),
      watch: registry.streamService("workflow", WorkflowsTag, (svc) => svc.watch),
      counts: registry.streamService("workflow", WorkflowsTag, (svc) => svc.counts),
    });
    const definitions = createLazyServiceFacade(registry, "workflow", WorkflowDefinitionsTag, {
      read: lazyEffectValue(registry, "workflow", WorkflowDefinitionsTag, (svc) => svc.read),
    });
    const current = yield* Effect.context<never>();
    yield* registry.provideHostContext(current);
    return Context.empty().pipe(
      Context.add(WorkflowsTag, workflows),
      Context.add(WorkflowDefinitionsTag, definitions),
    );
  }),
);

export const layerLazyWorkflowForge = Layer.effect(
  WorkflowForgeTag,
  Effect.gen(function* () {
    const ambient = yield* Effect.context<never>();
    const rc = yield* RcMap.make({
      idleTimeToLive: Duration.minutes(10),
      lookup: Effect.fn("WorkflowForge.lookup")(function* () {
        const mod = yield* Effect.promise(
          () => import("../../../workflow/observation/WorkflowForge.ts"),
        );
        return Context.getUnsafe(
          yield* Layer.build(mod.layer).pipe(Effect.provide(ambient), Effect.orDie),
          WorkflowForgeTag,
        );
      }),
    });
    const withForge = Effect.fn("WorkflowForge.withForge")(function* <A, E, R>(
      run: (forge: WorkflowForge.WorkflowForge["Service"]) => Effect.Effect<A, E, R>,
    ) {
      const callerCtx = yield* Effect.context<R>();
      return yield* Effect.scoped(
        RcMap.get(rc, "forge").pipe(
          Effect.orDie,
          Effect.flatMap((svc) => run(svc).pipe(Effect.provide(callerCtx))),
        ),
      );
    });
    return {
      issues: {
        list: (query) => withForge((f) => f.issues.list(query)),
        read: (issue) => withForge((f) => f.issues.read(issue)),
        comment: (issue, body) => withForge((f) => f.issues.comment(issue, body)),
        setState: (issue, state) => withForge((f) => f.issues.setState(issue, state)),
        create: (input) => withForge((f) => f.issues.create(input)),
      },
      pullRequests: {
        openedPage: (project, after, limit) =>
          withForge((f) => f.pullRequests.openedPage(project, after, limit)),
        listPage: (query, cursors) =>
          withForge((forge) => forge.pullRequests.listPage(query, cursors)),
        list: (query) => withForge((f) => f.pullRequests.list(query)),
        read: (pullRequest) => withForge((f) => f.pullRequests.read(pullRequest)),
        comment: (pullRequest, body) => withForge((f) => f.pullRequests.comment(pullRequest, body)),
        act: (pullRequest, action, options) =>
          withForge((f) => f.pullRequests.act(pullRequest, action, options)),
      },
    };
  }),
);

export const layerLazyTtsServiceWithHost = Layer.mergeAll(
  layerLazyTtsService,
  Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* Effect.serviceOption(BuiltInAppRegistry);
      if (Option.isNone(registry)) return;
      const context = yield* Effect.context<never>();
      yield* registry.value.provideHostContext(context);
    }),
  ),
);
