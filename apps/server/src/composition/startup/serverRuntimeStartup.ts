import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  DEFAULT_MODEL,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  isListedThreadLineage,
  type ModelSelection,
} from "@exodus/contracts/execution";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import type { Project } from "@exodus/contracts/workspace";
import { formatHostForUrl, isWildcardHost } from "@exodus/shared/hostClassification";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";

import { offerBounded } from "../../platform/observability/boundedQueue.ts";
import * as Ref from "effect/Ref";

import { sweepStalePendingAttachments } from "../../content/attachment/attachmentStore.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import {
  ServerRuntimeStartup,
  ServerRuntimeStartupError,
} from "../../host/diagnostics/serverRuntimeStartupPort.ts";
import * as ServiceLauncherClient from "../../host/connection/service/launcher/serviceLauncherClient.ts";
import { flushCompileCache } from "../../transport/cli/runtime/compileCache.ts";
import * as Keybindings from "../../host/settings/keybindings.ts";
import * as ExternalLauncher from "../../platform/process/externalLauncher.ts";
import * as EffectWorker from "../../execution/engine/effects/EffectWorker.ts";
import { ExodusRecoveryService } from "./exodusRecoveryService.ts";
import { StartupBarrierRegistry } from "../../execution/recovery/startupBarriers.ts";
import * as Orchestrator from "../../execution/engine/commands/router/Orchestrator.ts";
import * as ProviderRuntimeRecovery from "../../execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "../../execution/engine/sessions/ProviderSessionManager.ts";
import * as ThreadLaunch from "../../execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadManagement from "../../execution/engine/threads/ThreadManagementService.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import * as GitVcsDriver from "../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import * as RelayTransportPort from "../../host/connection/relay/RelayTransportPort.ts";
import * as ServerLifecycleEvents from "../../platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { forkParked, forkParkedFiber } from "../../platform/lifecycle/serverActivation.ts";
import * as ServerEnvironment from "../../host/connection/endpoints/ServerEnvironment.ts";
import * as EnvironmentAuth from "../../access/session/EnvironmentAuth.ts";
import {
  formatHeadlessServeOutput,
  issueHeadlessServeAccessInfo,
} from "../../host/connection/endpoints/startupAccess.ts";

export { ServerRuntimeStartup, ServerRuntimeStartupError };

interface QueuedCommand {
  readonly run: Effect.Effect<void, never>;
}

type CommandReadinessState = "pending" | "ready" | ServerRuntimeStartupError;

interface CommandGate {
  readonly awaitCommandReady: Effect.Effect<void, ServerRuntimeStartupError>;
  readonly signalCommandReady: Effect.Effect<void>;
  readonly failCommandReady: (error: ServerRuntimeStartupError) => Effect.Effect<void>;
  readonly enqueueCommand: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | ServerRuntimeStartupError>;
}

const settleQueuedCommand = <A, E>(deferred: Deferred.Deferred<A, E>, exit: Exit.Exit<A, E>) =>
  Exit.isSuccess(exit)
    ? Deferred.succeed(deferred, exit.value)
    : Deferred.failCause(deferred, exit.cause);

const COMMAND_QUEUE_CAPACITY = 256;

export const makeCommandGate = Effect.gen(function* () {
  const commandReady = yield* Deferred.make<void, ServerRuntimeStartupError>();
  const commandQueue = yield* Queue.bounded<QueuedCommand>(COMMAND_QUEUE_CAPACITY);
  const commandReadinessState = yield* Ref.make<CommandReadinessState>("pending");

  const commandWorker = Effect.forever(
    Queue.take(commandQueue).pipe(Effect.flatMap((command) => command.run)),
  );
  yield* Effect.forkScoped(commandWorker);

  const enqueueCommand = Effect.fn("serverRuntimeStartup.enqueueCommand")(function* <A, E>(
    effect: Effect.Effect<A, E>,
  ): Effect.fn.Return<A, E | ServerRuntimeStartupError> {
    const readinessState = yield* Ref.get(commandReadinessState);
    if (readinessState === "ready") {
      return yield* effect;
    }
    if (readinessState !== "pending") {
      return yield* readinessState;
    }

    const result = yield* Deferred.make<A, E | ServerRuntimeStartupError>();
    yield* offerBounded(
      commandQueue,
      {
        run: Deferred.await(commandReady).pipe(
          Effect.flatMap(() => effect),
          Effect.exit,
          Effect.flatMap((exit) => settleQueuedCommand(result, exit)),
        ),
      },
      "server.command",
      COMMAND_QUEUE_CAPACITY,
    );
    return yield* Deferred.await(result);
  });

  return {
    awaitCommandReady: Deferred.await(commandReady),
    signalCommandReady: Effect.gen(function* () {
      yield* Ref.set(commandReadinessState, "ready");
      yield* Deferred.succeed(commandReady, undefined).pipe(Effect.orDie);
    }),
    failCommandReady: Effect.fn("serverRuntimeStartup.failCommandReady")(function* (error) {
      yield* Ref.set(commandReadinessState, error);
      yield* Deferred.fail(commandReady, error).pipe(Effect.orDie);
    }),
    enqueueCommand,
  } satisfies CommandGate;
});

const getAutoBootstrapThreadModelSelection = (): ModelSelection => ({
  instanceId: ProviderInstanceId.make("pi"),
  model: DEFAULT_MODEL,
});

interface AutoBootstrapWelcomeTargets {
  readonly bootstrapProjectId?: ProjectId;
  readonly bootstrapThreadId?: ThreadId;
}

export const autoPullProjects = Effect.fn("autoPullProjects")(function* (
  projects: ReadonlyArray<Pick<Project, "id" | "workspaceRoot" | "autoPull">>,
  settings = DEFAULT_SERVER_SETTINGS,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const workspaceRoots = [
    ...new Set(
      projects
        .filter((project) => resolveProjectSettings(settings, project.id).settings.defaultAutoPull)
        .map((project) => project.workspaceRoot),
    ),
  ];

  yield* Effect.forEach(
    workspaceRoots,
    (cwd) =>
      Effect.gen(function* () {
        // Startup checks once, so it waits for the fetch rather than reading the old references.
        const status = yield* git
          .statusDetails(cwd)
          .pipe(Effect.provideService(GitVcsDriver.AwaitStatusFetch, true));
        if (
          !status.isRepo ||
          !status.isDefaultBranch ||
          !status.hasUpstream ||
          status.hasWorkingTreeChanges ||
          status.aheadCount > 0
        ) {
          yield* Effect.logDebug("Skipped automatic project pull", {
            cwd,
            reason: !status.isRepo
              ? "not-a-repository"
              : !status.isDefaultBranch
                ? "not-on-default-branch"
                : !status.hasUpstream
                  ? "no-upstream"
                  : status.hasWorkingTreeChanges
                    ? "working-tree-changes"
                    : "local-commits",
          });
          return;
        }

        if (status.behindCount <= 0) return;

        const result = yield* git.pullCurrentBranch(cwd);
        yield* Effect.logDebug("Automatic project pull completed", {
          cwd,
          status: result.status,
          refName: result.refName,
        });
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Automatic project pull failed", {
            cwd,
            cause,
          }),
        ),
      ),
    { concurrency: 4, discard: true },
  );
});

/** Deduplicated per-project auto-pull invoked lazily on first project activation instead of cold boot. */
export const makeOnDemandProjectAutoPull = Effect.fn("makeOnDemandProjectAutoPull")(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const pulledRoots = new Set<string>();

  return (cwd: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const found = yield* projects
        .findActiveByWorkspaceRoot(cwd)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(found)) return;
      const row = found.value;
      const settings = yield* serverSettings.getSettings;
      if (!resolveProjectSettings(settings, row.projectId).settings.defaultAutoPull) return;
      const workspaceRoot = row.workspaceRoot;
      if (pulledRoots.has(workspaceRoot)) return;
      pulledRoots.add(workspaceRoot);
      yield* autoPullProjects(
        [{ id: row.projectId, workspaceRoot, autoPull: row.autoPull }],
        settings,
      ).pipe(Effect.provideService(GitVcsDriver.GitVcsDriver, git));
    }).pipe(
      Effect.catch((cause) => Effect.logWarning("Failed on-demand automatic pull", { cwd, cause })),
    );
});

const resolveWelcomeBase = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const segments = serverConfig.cwd.split(/[/\\]/).filter(Boolean);
  const projectName = segments[segments.length - 1] ?? "project";

  return {
    cwd: serverConfig.cwd,
    projectName,
  } as const;
});

const resolveAutoBootstrapWelcomeTargets = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const randomUUID = random.uuidV4();
  const serverConfig = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunch.ThreadLaunchService;
  const path = yield* Path.Path;

  let bootstrapProjectId: ProjectId | undefined;
  let bootstrapThreadId: ThreadId | undefined;

  if (serverConfig.autoBootstrapProjectFromCwd) {
    const threadModelSelection = getAutoBootstrapThreadModelSelection();
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(yield* randomUUID),
        projectId: ProjectId.make(yield* randomUUID),
        title: path.basename(serverConfig.cwd) || "project",
        workspaceRoot: serverConfig.cwd,
      })
      .pipe(
        // A folder the project rules refuse must not stop the server from starting there.
        Effect.catchTags({
          ProjectInvalidError: (error) =>
            Effect.logWarning("Skipped bootstrap project", { detail: error.detail }).pipe(
              Effect.as(undefined),
            ),
        }),
      );
    if (bootstrapped === undefined) return {} satisfies AutoBootstrapWelcomeTargets;
    const { project } = bootstrapped;
    const existingThread = (yield* threads.listActiveShellIndex()).find(
      (thread) => thread.projectId === project.id && isListedThreadLineage(thread.lineage),
    );
    if (existingThread === undefined) {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const settings = yield* serverSettings.getSettings;
      const launched = yield* threadLaunch
        .launch({
          commandId: CommandId.make(yield* randomUUID),
          projectId: project.id,
          title: "New thread",
          modelSelection:
            resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection ??
            threadModelSelection,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: resolveProjectSettings(settings, project.id, project).settings
            .defaultRuntimeMode,
          workspaceStrategy: { type: "root" },
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          // The bootstrap thread is optional; its launch must not prevent opening the app.
          Effect.catchTags({
            ThreadManagementProviderInstanceDisabledError: (error) =>
              Effect.logInfo("Skipped bootstrap thread because its provider instance is disabled", {
                projectId: project.id,
                instanceId: error.instanceId,
              }).pipe(Effect.as(undefined)),
            ThreadLaunchError: (error) =>
              Effect.logWarning("Failed to launch bootstrap thread", {
                projectId: project.id,
                operation: error.operation,
              }).pipe(Effect.as(undefined)),
          }),
        );
      bootstrapProjectId = project.id;
      bootstrapThreadId = launched?.threadId;
    } else {
      bootstrapProjectId = project.id;
      bootstrapThreadId = existingThread.id;
    }
  }

  return {
    ...(bootstrapProjectId ? { bootstrapProjectId } : {}),
    ...(bootstrapThreadId ? { bootstrapThreadId } : {}),
  } satisfies AutoBootstrapWelcomeTargets;
});

const resolveStartupBrowserTarget = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const localUrl = `http://localhost:${serverConfig.port}`;
  const bindUrl =
    serverConfig.host && !isWildcardHost(serverConfig.host)
      ? `http://${formatHostForUrl(serverConfig.host)}:${serverConfig.port}`
      : localUrl;
  const baseTarget = serverConfig.devUrl?.toString() ?? bindUrl;
  return serverConfig.mode === "desktop"
    ? baseTarget
    : yield* serverAuth.issueStartupPairingUrl(baseTarget);
});

/** Prints the one-time admin pairing URL to stdout only; logger records reach trace files and collectors. */
export const announceStartupPairingUrl = (pairingUrl: string) =>
  Effect.logInfo("Authentication required. Open Exodus using the pairing URL.").pipe(
    Effect.andThen(Console.log(`  pairingUrl: ${pairingUrl}`)),
  );

// Pairing tokens belong only in announceStartupPairingUrl's stdout output.
export const logBrowserAutoOpenUnavailable = Effect.logInfo("browser auto-open unavailable", {
  hint: "Open the pairing URL above in your browser.",
});

export const maybeOpenBrowser = Effect.fn("serverRuntimeStartup.maybeOpenBrowser")(function* (
  target: string,
) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  if (serverConfig.noBrowser) {
    return;
  }
  const externalLauncher = yield* ExternalLauncher.ExternalLauncher;

  yield* externalLauncher.launchBrowser(target).pipe(
    // The target carries the pairing token, and a failed launch records its
    // command line on the span, so this call stays out of traces.
    Effect.withTracerEnabled(false),
    Effect.catch(() => logBrowserAutoOpenUnavailable),
  );
});

const runStartupPhase = <A, E, R>(phase: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    // Use span attributes; annotations would follow long-lived forked fibers for the server's lifetime.
    Effect.withSpan(`server.startup.${phase}`, { attributes: { "startup.phase": phase } }),
  );

interface StartupOptions {
  readonly activate?: Effect.Effect<void>;
  readonly awaitAuxiliaryParked?: Effect.Effect<void>;
  readonly abort?: (error: ServerRuntimeStartupError) => Effect.Effect<void>;
}

export const startEffectWorkerWithRelay = Effect.fn(
  "ServerRuntimeStartup.startEffectWorkerWithRelay",
)(function* <WorkerContext, RelayContext>(input: {
  readonly runWorker: Effect.Effect<void, never, WorkerContext>;
  readonly startRelay: Effect.Effect<void, never, RelayContext>;
  readonly workerFiberRef: Ref.Ref<Fiber.Fiber<void, never> | null>;
}) {
  const workerFiber = yield* forkParkedFiber(input.runWorker);
  yield* Ref.set(input.workerFiberRef, workerFiber);
  yield* input.startRelay.pipe(
    Effect.onExit((exit) => {
      if (Exit.isSuccess(exit)) {
        return Effect.void;
      }
      return Ref.getAndSet(input.workerFiberRef, null).pipe(
        Effect.flatMap((ownedWorkerFiber) =>
          ownedWorkerFiber === null
            ? Effect.void
            : Fiber.interrupt(ownedWorkerFiber).pipe(Effect.asVoid),
        ),
      );
    }),
  );
});

const recoverOnStartup = Effect.gen(function* () {
  const recovery = yield* ExodusRecoveryService;
  const barriers = yield* StartupBarrierRegistry;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const report = yield* runStartupPhase(
    "exodus.recovery",
    recovery.recoverOnStartup(
      Effect.gen(function* () {
        yield* runStartupPhase(
          "orchestration-v2.delegated-tasks.recover",
          orchestrator.recoverDelegatedTasks,
        );
        yield* barriers.markReady;
      }),
    ),
  );
  yield* Effect.logInfo("Exodus startup recovery completed", report);
});

const make = Effect.fn("serverRuntimeStartup.make")(function* <E, R>(
  recover: Effect.Effect<void, E, R>,
  options?: StartupOptions,
) {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const keybindings = yield* Keybindings.Keybindings;
  const providerRuntimeRecovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const relayTransport = yield* RelayTransportPort.RelayTransportPort;
  const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const random = yield* SecureRandom.SecureRandom;
  const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;

  const commandGate = yield* makeCommandGate;
  const httpListening = yield* Deferred.make<void>();
  const effectWorkerFiber = yield* Ref.make<Fiber.Fiber<void, never> | null>(null);

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* commandGate.failCommandReady(
        new ServerRuntimeStartupError({
          mode: serverConfig.mode,
          host: serverConfig.host ?? null,
          port: serverConfig.port,
          cause: "Server runtime is shutting down.",
        }),
      );
      const workerFiber = yield* Ref.getAndSet(effectWorkerFiber, null);
      if (workerFiber !== null) {
        yield* Fiber.interrupt(workerFiber).pipe(Effect.ignore);
      }
      yield* providerRuntimeRecovery.prepareForShutdown.pipe(
        Effect.ensuring(providerSessions.shutdown),
      );
      const reconciliation = yield* providerRuntimeRecovery.reconcile("shutdown");
      yield* Effect.logInfo("V2 orchestration shutdown reconciliation completed", reconciliation);
    }).pipe(
      Effect.withSpan("server.shutdown"),
      Effect.catchCause((cause) =>
        Effect.logWarning("V2 orchestration shutdown reconciliation failed", {
          cause: Cause.pretty(cause),
        }),
      ),
    ),
  );

  const startup = Effect.gen(function* () {
    yield* Effect.logDebug("startup phase: starting keybindings runtime");
    yield* runStartupPhase(
      "keybindings.start",
      keybindings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start keybindings runtime", {
            path: error.configPath,
            detail: error.detail,
            cause: error.cause,
          }),
        ),
      ),
    );

    yield* Effect.logDebug("startup phase: starting server settings runtime");
    yield* runStartupPhase(
      "settings.start",
      serverSettings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start server settings runtime", {
            path: error.settingsPath,
            operation: error.operation,
            providerInstanceId: error.providerInstanceId,
            environmentVariable: error.environmentVariable,
            cause: error.cause,
          }),
        ),
      ),
    );

    yield* forkParked(
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((nowMs) => {
          const swept = sweepStalePendingAttachments({
            attachmentsDir: serverConfig.attachmentsDir,
            nowMs,
          });
          return swept.deleted > 0
            ? Effect.logInfo("Removed expired attachment uploads on startup.", {
                deleted: swept.deleted,
              })
            : Effect.void;
        }),
      ),
    );

    const welcomeBase = yield* resolveWelcomeBase;
    const environment = yield* serverEnvironment.getDescriptor;
    yield* recover;
    yield* runStartupPhase(
      "orchestration-v2.effect-worker.start",
      startEffectWorkerWithRelay({
        runWorker: EffectWorker.runDaemon,
        startRelay: relayTransport.startRelayAgent.pipe(
          Effect.catchTags({
            RelayTransportError: (error) =>
              Effect.logWarning("Relay transport agent failed to start.", { error }),
          }),
        ),
        workerFiberRef: effectWorkerFiber,
      }),
    );
    const bootstrapTargets: AutoBootstrapWelcomeTargets = serverConfig.autoBootstrapProjectFromCwd
      ? yield* runStartupPhase(
          "welcome.autobootstrap",
          resolveAutoBootstrapWelcomeTargets.pipe(
            Effect.provideService(SecureRandom.SecureRandom, random),
          ),
        )
      : {};

    yield* forkParked(
      Effect.gen(function* () {
        if (serverConfig.startupPresentation === "headless") {
          yield* Effect.logDebug("startup phase: headless access info");
          const accessInfo = yield* issueHeadlessServeAccessInfo();
          yield* runStartupPhase(
            "headless.output",
            Console.log(formatHeadlessServeOutput(accessInfo)),
          );
        } else {
          yield* Effect.logDebug("startup phase: browser open check");
          const startupBrowserTarget = yield* resolveStartupBrowserTarget;
          if (serverConfig.mode !== "desktop") {
            yield* announceStartupPairingUrl(startupBrowserTarget);
          }
          yield* runStartupPhase("browser.open", maybeOpenBrowser(startupBrowserTarget));
        }
      }),
    );

    yield* Effect.logDebug("startup phase: waiting for http listener");
    yield* runStartupPhase("http.wait", Deferred.await(httpListening));
    yield* runStartupPhase("auxiliary-roots.parked", options?.awaitAuxiliaryParked ?? Effect.void);

    const updateOutcome = yield* launcher.prepareTrial({ baseDir: serverConfig.baseDir });

    yield* Effect.logDebug("startup phase: publishing welcome event", {
      environmentId: environment.environmentId,
      cwd: welcomeBase.cwd,
      projectName: welcomeBase.projectName,
      bootstrapProjectId: bootstrapTargets.bootstrapProjectId,
      bootstrapThreadId: bootstrapTargets.bootstrapThreadId,
    });
    yield* runStartupPhase(
      "welcome.publish",
      lifecycleEvents.publish({
        version: 1,
        type: "welcome",
        payload: {
          environment,
          ...welcomeBase,
          ...bootstrapTargets,
        },
      }),
    );

    yield* options?.activate ?? Effect.void;
    yield* Effect.logDebug("Accepting commands");
    yield* commandGate.signalCommandReady;
    yield* Effect.logDebug("startup phase: publishing ready event");
    yield* runStartupPhase(
      "ready.publish",
      lifecycleEvents.publish({
        version: 1,
        type: "ready",
        payload: {
          at: DateTime.formatIso(yield* DateTime.now),
          environment,
          ...(updateOutcome === undefined ? {} : { updateOutcome }),
        },
      }),
    );
    yield* Effect.logDebug("startup phase: complete");
    yield* flushCompileCache;
  }).pipe(
    Effect.withSpan("server.startup", {
      kind: "server",
      root: true,
      attributes: {
        "server.mode": serverConfig.mode,
        "server.port": serverConfig.port,
        "server.host": serverConfig.host ?? "default",
      },
    }),
  );

  yield* Effect.forkScoped(
    Effect.exit(startup).pipe(
      Effect.flatMap((startupExit) => {
        if (Exit.isSuccess(startupExit)) return Effect.void;
        const error = new ServerRuntimeStartupError({
          mode: serverConfig.mode,
          host: serverConfig.host ?? null,
          port: serverConfig.port,
          cause: startupExit.cause,
        });
        return Effect.logError("server runtime startup failed", {
          cause: Cause.pretty(startupExit.cause),
        }).pipe(
          Effect.andThen(commandGate.failCommandReady(error)),
          Effect.andThen(options?.abort?.(error) ?? Effect.void),
        );
      }),
    ),
  );

  return {
    awaitCommandReady: commandGate.awaitCommandReady,
    markHttpListening: Deferred.succeed(httpListening, undefined),
    enqueueCommand: commandGate.enqueueCommand,
  } satisfies ServerRuntimeStartup["Service"];
});

export const layerWithOptions = (options?: StartupOptions) =>
  Layer.effect(ServerRuntimeStartup, make(Effect.void, options));

export const layerProduction = (options: StartupOptions) =>
  Layer.effect(ServerRuntimeStartup, make(recoverOnStartup, options));
