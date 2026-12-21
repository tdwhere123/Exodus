import {
  type ServerConfig,
  type ServerLifecycleStreamReadyEvent,
  type ServerSelfUpdateResult,
} from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "../../../transport/rpc/runtime.ts";
import * as EnvironmentRegistry from "../../connection/supervisor/registry.ts";
import * as Persistence from "../../connection/storage/persistence.ts";
import {
  currentSession,
  request,
  requestInSession,
  runStreamInSession,
  subscribe,
  subscribeDynamicWithSession,
  type EnvironmentRpcInput,
} from "../../../transport/rpc/client.ts";
import type { RpcSession } from "../../../transport/rpc/session.ts";
import { reuseUnchanged } from "./serverConfigProjection.ts";
import {
  type FetchedMachineCatalog,
  serverConfigStateChanges,
  resolveServerConfigValue,
  type FetchedWorkspaceSnapshot,
  withFetchedWorkspaceSnapshots,
} from "./configSync.ts";
import {
  type ServerUpdateStage,
  type ServerUpdateTarget,
  serverUpdateStateAtom,
  serverUpdateStateForProgressEvent,
  resolveServerUpdateProgressResult,
  isLegacyUpdateHandoffLoss,
  SERVER_UPDATE_ACCEPTING_READY_TIMEOUT,
  IDLE_SERVER_UPDATE_STATE,
  nudgeReconnectDuringUpdateRestart,
  SERVER_UPDATE_RESUME_TIMEOUT,
  matchesServerUpdateResumeEvent,
  ServerUpdateResumeTimeoutError,
  waitForDesktopUpdateTarget,
  runDesktopCommitWithReconnectObserver,
  validateServerUpdateReadyEvent,
  serverUpdateStateForServerVersion,
  EMPTY_SERVER_UPDATE_STATE_ATOM,
  localizeServerSelfUpdateError,
  serverUpdateFailure,
} from "./serverUpdate.ts";

interface UpdateProgress {
  targetVersion: string;
  fromVersion: string;
  currentStage: ServerUpdateStage;
  desktopCommitLostTransport: boolean;
  accepting: { readonly session: RpcSession; readonly at: string } | undefined;
  acceptedAt: string | undefined;
}

type ConfigValue = (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
// Preserve the update command span across the reconnect observer and scheduler.
const observeRestart = Effect.fnUntraced(function* (
  target: ServerUpdateTarget,
  progress: UpdateProgress,
  atomRegistry: AtomRegistry.AtomRegistry,
  configValueAtom: ConfigValue,
  stateAtom: ReturnType<typeof serverUpdateStateAtom>,
) {
  const environmentRegistry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const desktopCommitStarting = yield* Deferred.make<void>();
  const desktopReconnectObserverArmed = yield* Deferred.make<void>();
  const desktopReconnected = yield* Deferred.make<void>();

  // The baseline only describes the accepting process if the request rides its session,
  // so the session read here is the one the request is sent on.
  const acceptingSession = currentSession().pipe(
    Effect.tap((session) =>
      Effect.sync(() => {
        progress.acceptedAt =
          progress.accepting?.session === session ? progress.accepting.at : undefined;
      }),
    ),
  );
  yield* Deferred.await(desktopCommitStarting).pipe(
    Effect.andThen(
      environmentRegistry.stateChanges(target.environmentId).pipe(
        Stream.tap(() => Deferred.succeed(desktopReconnectObserverArmed, undefined)),
        Stream.dropWhile((state) => state.phase === "connected"),
        Stream.filter((state) => state.phase === "connected"),
        Stream.runHead,
      ),
    ),
    Effect.andThen(Deferred.succeed(desktopReconnected, undefined)),
    Effect.forkChild,
  );

  return {
    target,
    progress,
    atomRegistry,
    configValueAtom,
    stateAtom,
    environmentRegistry,
    desktopCommitStarting,
    desktopReconnectObserverArmed,
    desktopReconnected,
    acceptingSession,
  };
});

type UpdateSession = Effect.Success<ReturnType<typeof observeRestart>>;
// Preserve the RPC span for progress and unary updates.
const requestUpdate = Effect.fnUntraced(function* (
  session: UpdateSession,
  currentConfig: ServerConfig | null,
) {
  const { target, progress, atomRegistry, stateAtom, environmentRegistry, acceptingSession } =
    session;
  const supportsProgress =
    currentConfig?.environment.capabilities.serverSelfUpdateProgress === true;
  const updateResult: ServerSelfUpdateResult = supportsProgress
    ? yield* Effect.gen(function* () {
        let receivedProgress = false;
        const terminal = yield* Ref.make<Option.Option<ServerSelfUpdateResult>>(Option.none());
        const streamExit = yield* environmentRegistry
          .runStream(
            target.environmentId,
            Stream.unwrap(
              acceptingSession.pipe(
                Effect.map((session) =>
                  runStreamInSession(
                    session,
                    WS_METHODS.serverUpdateServerWithProgress,
                    target.input,
                  ),
                ),
              ),
            ),
          )
          .pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                receivedProgress ||= event.type === "progress";
                const state = serverUpdateStateForProgressEvent(
                  progress.fromVersion,
                  progress.targetVersion,
                  event,
                );
                progress.currentStage = state.stage;
                atomRegistry.set(stateAtom, state);
              }).pipe(
                Effect.andThen(
                  event.type === "complete"
                    ? Ref.set(terminal, Option.some(event.result))
                    : Effect.void,
                ),
              ),
            ),
            Effect.exit,
          );
        const selfUpdateMethod = currentConfig?.environment.capabilities.serverSelfUpdate;
        // Desktop preparation needs its terminal commit token.
        const accepted =
          receivedProgress &&
          (selfUpdateMethod === "boot-service" || selfUpdateMethod === "respawn")
            ? { targetVersion: progress.targetVersion, method: selfUpdateMethod }
            : undefined;
        return yield* resolveServerUpdateProgressResult(
          progress.targetVersion,
          yield* Ref.get(terminal),
          streamExit,
          accepted,
        );
      })
    : yield* Effect.gen(function* () {
        const selfUpdateMethod = currentConfig?.environment.capabilities.serverSelfUpdate;
        const exit = yield* environmentRegistry
          .run(
            target.environmentId,
            acceptingSession.pipe(
              Effect.flatMap((session) =>
                requestInSession(session, WS_METHODS.serverUpdateServer, target.input),
              ),
            ),
          )
          .pipe(Effect.exit);
        if (Exit.isSuccess(exit)) {
          return exit.value;
        }
        if (
          (selfUpdateMethod === "boot-service" || selfUpdateMethod === "respawn") &&
          isLegacyUpdateHandoffLoss(exit.cause)
        ) {
          // Older servers can tear down the transport before their
          // unary acknowledgement arrives. Treat only that transport
          // loss as a handoff, then prove it by waiting for target ready.
          return { targetVersion: progress.targetVersion, method: selfUpdateMethod };
        }
        return yield* Effect.failCause(exit.cause);
      });

  return updateResult;
});

// The scheduler owns the entire prepare and commit operation.
const commitUpdate = Effect.fnUntraced(function* (session: UpdateSession) {
  const {
    target,
    progress,
    atomRegistry,
    configValueAtom,
    stateAtom,
    environmentRegistry,
    desktopCommitStarting,
    desktopReconnectObserverArmed,
  } = session;
  const currentConfig = atomRegistry.get(configValueAtom(target.environmentId));
  progress.fromVersion = currentConfig?.environment.serverVersion ?? progress.targetVersion;
  atomRegistry.set(stateAtom, {
    status: "running",
    stage: progress.currentStage,
    fromVersion: progress.fromVersion,
    targetVersion: progress.targetVersion,
  });
  // Only launcher updates carry an updateId. Read before the request so a ready from
  // after it can never pose as the accepting process.
  if (currentConfig?.environment.capabilities.serverSelfUpdate === "boot-service") {
    progress.accepting = yield* environmentRegistry
      .followStream(
        target.environmentId,
        subscribeDynamicWithSession(WS_METHODS.subscribeServerLifecycle, () => Effect.succeed({})),
      )
      .pipe(
        Stream.filter(
          (entry): entry is readonly [RpcSession, ServerLifecycleStreamReadyEvent] =>
            entry[1].type === "ready",
        ),
        Stream.map(([session, ready]) => ({ session, at: ready.payload.at })),
        Stream.runHead,
        Effect.timeoutOption(SERVER_UPDATE_ACCEPTING_READY_TIMEOUT),
        Effect.map((head) => Option.getOrUndefined(Option.flatten(head))),
        Effect.orElseSucceed(() => undefined),
      );
  }

  const updateResult = yield* requestUpdate(session, currentConfig);
  if (updateResult.method === "desktop-app" && updateResult.desktopUpdateToken !== undefined) {
    yield* Deferred.succeed(desktopCommitStarting, undefined);
    yield* Deferred.await(desktopReconnectObserverArmed);
    const commitExit = yield* environmentRegistry
      .run(
        target.environmentId,
        request(WS_METHODS.serverCommitDesktopUpdate, {
          requestId: updateResult.desktopUpdateToken,
        }),
      )
      .pipe(Effect.exit);
    if (Exit.isFailure(commitExit) && !isLegacyUpdateHandoffLoss(commitExit.cause)) {
      return yield* Effect.failCause(commitExit.cause);
    }
    progress.desktopCommitLostTransport = Exit.isFailure(commitExit);
  }

  progress.targetVersion = updateResult.targetVersion;

  progress.currentStage = "resuming";
  atomRegistry.set(stateAtom, {
    status: "running",
    stage: progress.currentStage,
    fromVersion: progress.fromVersion,
    targetVersion: progress.targetVersion,
  });
  return updateResult;
});

// Keep the original command span while awaiting the new process.
const awaitRestart = Effect.fnUntraced(function* (
  session: UpdateSession,
  result: ServerSelfUpdateResult,
) {
  const { target, progress, atomRegistry, stateAtom, environmentRegistry, desktopReconnected } =
    session;
  // A track switch's desktop host already on its track's newest build only saved the
  // track; nothing restarts.
  if (
    result.method === "desktop-app" &&
    result.desktopUpdateToken === undefined &&
    result.targetVersion === progress.fromVersion
  ) {
    atomRegistry.set(stateAtom, IDLE_SERVER_UPDATE_STATE);
    return result;
  }

  yield* nudgeReconnectDuringUpdateRestart({
    stateChanges: environmentRegistry.stateChanges(target.environmentId),
    retryNow: environmentRegistry.retryNow(target.environmentId),
  }).pipe(Effect.forkChild);

  if (result.method === "desktop-app" && progress.desktopCommitLostTransport) {
    yield* Deferred.await(desktopReconnected).pipe(Effect.timeout(SERVER_UPDATE_RESUME_TIMEOUT));
  }

  const waitForReady = environmentRegistry
    .followStream(target.environmentId, subscribe(WS_METHODS.subscribeServerLifecycle, {}))
    .pipe(
      Stream.filter(
        (event): event is ServerLifecycleStreamReadyEvent =>
          event.type === "ready" &&
          matchesServerUpdateResumeEvent(result, event, progress.acceptedAt),
      ),
      Stream.runHead,
      Effect.timeoutOption(SERVER_UPDATE_RESUME_TIMEOUT),
      Effect.map(Option.flatten),
    );
  const nextReady = waitForReady.pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          new ServerUpdateResumeTimeoutError({
            environmentId: target.environmentId,
            targetVersion: progress.targetVersion,
          }),
        onSome: Effect.succeed,
      }),
    ),
  );
  const desktopUpdateToken = result.desktopUpdateToken;
  const resumed =
    result.method === "desktop-app" && desktopUpdateToken !== undefined
      ? yield* waitForDesktopUpdateTarget(
          result.targetVersion,
          nextReady,
          runDesktopCommitWithReconnectObserver(
            environmentRegistry.stateChanges(target.environmentId),
            environmentRegistry
              .run(
                target.environmentId,
                request(WS_METHODS.serverCommitDesktopUpdate, {
                  requestId: desktopUpdateToken,
                }),
              )
              .pipe(Effect.asVoid),
          ),
        )
      : yield* nextReady;
  yield* validateServerUpdateReadyEvent(result, resumed);

  atomRegistry.set(stateAtom, IDLE_SERVER_UPDATE_STATE);
  return result;
});

function createConfigProjection<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry.EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E
  >,
  options: {
    readonly initialConfigValueAtom: (
      environmentId: EnvironmentId,
    ) => Atom.Atom<ServerConfig | null>;
    readonly environmentThemes?: boolean;
    readonly usageLimitsCommand?: boolean;
    readonly providerCatalogsOnDemand?: boolean;
    readonly providerCatalogDigests?: boolean;
    readonly providerStatusDeltas?: boolean;
    /** Machine refresh replies carry no providers; the config stream already delivers them. */
    readonly omitRefreshedProviders?: boolean;
  },
) {
  const configScheduler = createAtomCommandScheduler();
  const updateScheduler = createAtomCommandScheduler();
  const configConcurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const fetchedMachineCatalogsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<FetchedMachineCatalog>>([]).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-data:server:fetched-machine-catalogs:${environmentId}`),
    ),
  );
  const configProjectionFamily = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom((get) =>
        serverConfigStateChanges(
          environmentId,
          {
            ...(options.environmentThemes === true ? { environmentThemes: true } : {}),
            ...(options.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
            ...(options.providerCatalogsOnDemand === true
              ? { providerCatalogsOnDemand: true }
              : {}),
            ...(options.providerCatalogDigests === true ? { providerCatalogDigests: true } : {}),
            ...(options.providerStatusDeltas === true ? { providerStatusDeltas: true } : {}),
          },
          // Scoped to the stream, which restarts with every new session.
          AtomRegistry.toStream(get.registry, fetchedMachineCatalogsAtom(environmentId)),
        ),
      )
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:server:config-projection:${environmentId}`),
      ),
  );
  const configProjection = (target: {
    readonly environmentId: EnvironmentId;
    readonly input: EnvironmentRpcInput<typeof WS_METHODS.subscribeServerConfig>;
  }) => configProjectionFamily(target.environmentId);
  const fetchedWorkspaceSnapshotsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<FetchedWorkspaceSnapshot>>([]).pipe(
      Atom.keepAlive,
      Atom.withLabel(`environment-data:server:fetched-workspace-snapshots:${environmentId}`),
    ),
  );
  const emptyConfigAtom = Atom.make<ServerConfig | null>(null).pipe(
    Atom.withLabel("environment-data:server:config:empty"),
  );
  const configValueAtom = Atom.family((environmentId: EnvironmentId | null) => {
    if (environmentId === null) {
      return emptyConfigAtom;
    }
    let previousProviders: ServerConfig["providers"] | undefined;
    return Atom.make((get): ServerConfig | null => {
      const projection = AsyncResult.getOrElse(
        get(configProjection({ environmentId, input: {} })),
        () => null,
      );
      const config = resolveServerConfigValue(
        projection,
        get(options.initialConfigValueAtom(environmentId)),
      );
      if (config === null) return null;
      const merged = withFetchedWorkspaceSnapshots(
        config,
        get(fetchedWorkspaceSnapshotsAtom(environmentId)),
      );
      if (merged === config) return config;
      // Keep provider identities stable across config events; the projection already reuses the rest.
      previousProviders = reuseUnchanged(previousProviders, merged.providers);
      return { ...merged, providers: previousProviders };
    }).pipe(Atom.withLabel(`environment-data:server:config:${environmentId}`));
  });
  const updateStateValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      serverUpdateStateForServerVersion(
        get(serverUpdateStateAtom(environmentId)),
        get(configValueAtom(environmentId))?.environment.serverVersion ?? null,
      ),
    ).pipe(Atom.withLabel(`environment-data:server:update-state-value:${environmentId}`)),
  );
  const updateStateAtom = (environmentId: EnvironmentId | null) =>
    environmentId === null ? EMPTY_SERVER_UPDATE_STATE_ATOM : updateStateValueAtom(environmentId);

  return {
    runtime,
    options,
    configScheduler,
    updateScheduler,
    configConcurrency,
    fetchedMachineCatalogsAtom,
    configProjection,
    fetchedWorkspaceSnapshotsAtom,
    configValueAtom,
    updateStateAtom,
  };
}

function createUpdateCommand<R, E>(ctx: ReturnType<typeof createConfigProjection<R, E>>) {
  const { runtime, configScheduler, updateScheduler, configConcurrency, configValueAtom } = ctx;
  const updateServer = createRuntimeCommand<
    EnvironmentRegistry.EnvironmentRegistry | Persistence.EnvironmentCacheStore | R,
    E,
    ServerUpdateTarget,
    ServerSelfUpdateResult,
    unknown
  >(runtime, {
    label: "environment-data:server:update-server",
    scheduler: updateScheduler,
    concurrency: configConcurrency,
    execute: Effect.fn("ServerUpdate.updateServer")(function (target, atomRegistry) {
      const stateAtom = serverUpdateStateAtom(target.environmentId);
      const targetVersion = target.input.targetVersion;
      const fromVersion =
        atomRegistry.get(configValueAtom(target.environmentId))?.environment.serverVersion ??
        targetVersion;
      const progress: UpdateProgress = {
        fromVersion,
        targetVersion,
        currentStage: "downloading",
        desktopCommitLostTransport: false,
        accepting: undefined,
        acceptedAt: undefined,
      };
      atomRegistry.set(stateAtom, {
        status: "running",
        stage: progress.currentStage,
        fromVersion: progress.fromVersion,
        targetVersion: progress.targetVersion,
      });

      return Effect.gen(function* () {
        const session = yield* observeRestart(
          target,
          progress,
          atomRegistry,
          configValueAtom,
          stateAtom,
        );
        const result = yield* configScheduler.schedule(
          atomRegistry,
          configConcurrency,
          target,
          commitUpdate(session).pipe(Effect.mapError(localizeServerSelfUpdateError)),
        );
        return yield* awaitRestart(session, result);
      }).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (Exit.isSuccess(exit)) {
              return;
            }
            if (Cause.hasInterruptsOnly(exit.cause)) {
              atomRegistry.set(stateAtom, IDLE_SERVER_UPDATE_STATE);
              return;
            }
            atomRegistry.set(stateAtom, {
              status: "failed",
              stage: progress.currentStage,
              fromVersion: progress.fromVersion,
              targetVersion: progress.targetVersion,
              ...serverUpdateFailure(Cause.squash(exit.cause)),
            });
          }),
        ),
      );
    }),
  });

  return { ...ctx, updateServer };
}

export { createUpdateCommand, createConfigProjection };
