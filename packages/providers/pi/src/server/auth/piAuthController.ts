import {
  ProviderSetupError,
  type ProviderAuthRespondInput,
  type ProviderAuthState,
} from "@exodus/contracts/execution";
import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ProviderAuthController } from "@exodus/provider-core/server/auth";
import { randomUuidV4 } from "@exodus/provider-core/server/randomUuid";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { resolvePiAuthMethodSpec, type PiAuthMethodSpec } from "./authCatalog.ts";
import {
  makeIdleAuthState,
  makeInitialFlowBodyState,
  parseApiKeyCredentials,
  parseCustomEndpointCredentials,
  parseRemovalTarget,
  projectFlowForOwner,
} from "./authForms.ts";
import {
  clearAllPiCredentials,
  deletePiCredential,
  readPiAuthFile,
  readPiModelsProviderIds,
  removePiCustomEndpoint,
  savePiApiKey,
  upsertPiCustomEndpoint,
} from "./authStorage.ts";
import { runPiModelRuntimeOAuth, type PiOAuthLoginRunner } from "./oauthFlow.ts";
import {
  cancelActiveAuthFlow,
  closeActiveFlow,
  commitAuthChange,
  completeOAuthCallback,
  failAuthSetup,
  launchOAuthFlow,
  publishAuthBroadcast,
  readPiAuthCatalog,
  registerFlowFinalizer,
  requireOwnedAuthFlow,
  respondOAuthInteraction,
  type PiActiveFlow,
  type PiAgentDirLockEntry,
  type PiAuthAccessGate,
  type PiAuthBroadcast,
  type PiAuthRuntimeContext,
} from "./piAuthFlowSession.ts";

export interface MakePiAuthControllerInput {
  readonly instanceId: ProviderInstanceId;
  readonly agentDir: string;
  readonly probeCwd: string;
  readonly snapshot: { readonly refresh: Effect.Effect<unknown> };
  readonly oauthRunner?: PiOAuthLoginRunner;
}

const isProviderSetupError = Schema.is(ProviderSetupError);

class PiAgentDirLocks extends Context.Reference<Map<string, PiAgentDirLockEntry>>(
  "@exodus/provider-pi/server/auth/PiAgentDirLocks",
  { defaultValue: () => new Map() },
) {}

function normalizeAgentDirKey(
  pathService: Path.Path,
  platform: NodeJS.Platform,
  agentDir: string,
): string {
  const resolved = pathService.resolve(agentDir);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function acquireAgentDirLock(
  locks: Map<string, PiAgentDirLockEntry>,
  key: string,
): PiAgentDirLockEntry {
  let entry = locks.get(key);
  if (!entry) {
    entry = { semaphore: Semaphore.makeUnsafe(1), refCount: 0, changingCount: 0 };
    locks.set(key, entry);
  }
  entry.refCount += 1;
  return entry;
}

function releaseAgentDirLock(locks: Map<string, PiAgentDirLockEntry>, key: string): void {
  const entry = locks.get(key);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0 && entry.changingCount === 0) locks.delete(key);
}

const closeAllAccessLeases = Effect.fn("PiAuthGate.closeAll")(function* (
  sessions: Set<Scope.Closeable>,
) {
  while (sessions.size > 0) {
    yield* Effect.forEach(Array.from(sessions), (session) => Scope.close(session, Exit.void), {
      discard: true,
      concurrency: "unbounded",
    });
  }
});

function makeAccessGate(
  instanceId: ProviderInstanceId,
  changingRef: Ref.Ref<boolean>,
  dirLock: PiAgentDirLockEntry,
): PiAuthAccessGate {
  const sessions = new Set<Scope.Closeable>();
  const ensureIdle = Effect.fnUntraced(function* (child: Scope.Closeable) {
    if ((yield* Ref.get(changingRef)) || dirLock.changingCount > 0) {
      yield* Scope.close(child, Exit.void);
      return yield* new ProviderSetupError({
        instanceId,
        operation: "start",
        detail: "Pi credentials are currently being updated.",
      });
    }
  });
  const withAccess: NonNullable<ProviderAuthController["withAccess"]> = (task) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const parent = yield* Scope.Scope;
        const child = yield* Scope.make();
        yield* Scope.addFinalizer(
          child,
          Effect.sync(() => {
            sessions.delete(child);
          }),
        );
        sessions.add(child);
        yield* ensureIdle(child);
        yield* Scope.addFinalizer(parent, Scope.close(child, Exit.void));
        yield* ensureIdle(child);
        const fiber = yield* restore(task).pipe(
          Effect.provideService(Scope.Scope, child),
          Effect.forkIn(child),
        );
        return yield* restore(Fiber.await(fiber)).pipe(
          Effect.flatten,
          Effect.onExit((result) =>
            Exit.isFailure(result) ? Scope.close(child, Exit.void) : Effect.void,
          ),
        );
      }),
    );
  return { withAccess, closeAll: closeAllAccessLeases(sessions) };
}

const createFlowRecord = Effect.fn("PiAuthController.createFlow")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  stopSessions: Effect.Effect<void, ProviderSetupError> | undefined,
  spec: PiAuthMethodSpec,
  onCredentialsChanged: Effect.Effect<void> | undefined,
) {
  const flowId = yield* randomUuidV4;
  const interactionId = yield* randomUuidV4;
  const flow: PiActiveFlow = {
    flowId,
    ownerSessionId,
    methodSpec: spec,
    interactionId,
    stopSessions: stopSessions ?? Effect.void,
    onCredentialsChanged: onCredentialsChanged ?? Effect.void,
    flowScope: yield* Scope.fork(ctx.controllerScope, "sequential"),
    firstInteractionDeferred: yield* Deferred.make<void>(),
    settledDeferred: yield* Deferred.make<ProviderAuthState>(),
    submittedSecrets: new Set(),
    eventsQueue: null,
    pendingPrompt: null,
    queuedManualCode: null,
    committing: false,
    cancelled: false,
    wroteAuthFile: false,
    state: makeInitialFlowBodyState(flowId, interactionId, spec),
  };
  yield* registerFlowFinalizer(ctx, flow);
  return flow;
});

const startAuthFlow = Effect.fn("PiAuthController.start")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  stopSessions: Effect.Effect<void, ProviderSetupError> | undefined,
  methodId: string | undefined,
  callbackMode: "server" | "client" | undefined,
  onCredentialsChanged: Effect.Effect<void> | undefined,
) {
  if ((yield* Ref.get(ctx.changingRef)) || ctx.dirLock.changingCount > 0) {
    return yield* failAuthSetup(
      ctx,
      "start",
      "Another credential update is already in progress. Try again.",
    );
  }
  const spec = resolvePiAuthMethodSpec(methodId, callbackMode);
  if (spec === null) return yield* failAuthSetup(ctx, "start", "Unsupported Pi sign-in method.");
  yield* closeActiveFlow(ctx, yield* Ref.getAndSet(ctx.activeFlowRef, null));
  const flow = yield* createFlowRecord(
    ctx,
    ownerSessionId,
    stopSessions,
    spec,
    onCredentialsChanged,
  );
  yield* Ref.set(ctx.activeFlowRef, flow);
  const initialState = projectFlowForOwner(
    ctx.instanceId,
    ownerSessionId,
    yield* readPiAuthCatalog(ctx),
    flow,
  );
  yield* publishAuthBroadcast(ctx, ownerSessionId, initialState);
  if (spec.kind !== "oauth") {
    yield* Deferred.succeed(flow.firstInteractionDeferred, undefined).pipe(Effect.ignore);
    return initialState;
  }
  yield* launchOAuthFlow(ctx, flow);
  yield* Deferred.await(flow.firstInteractionDeferred).pipe(
    Effect.timeoutOption("15 seconds"),
    Effect.asVoid,
  );
  const latestFlow = yield* Ref.get(ctx.activeFlowRef);
  const latestCatalog = yield* readPiAuthCatalog(ctx);
  if (latestFlow !== flow) {
    const settled = yield* Deferred.poll(flow.settledDeferred);
    if (Option.isSome(settled)) {
      const settledState = yield* settled.value;
      if (settledState.phase === "failed") {
        return yield* failAuthSetup(ctx, "start", settledState.message ?? "Sign-in failed.");
      }
      return settledState;
    }
    return makeIdleAuthState(ctx.instanceId, latestCatalog);
  }
  return projectFlowForOwner(ctx.instanceId, ownerSessionId, latestCatalog, latestFlow);
});

const respondCredentialSubmission = Effect.fn("PiAuthController.respondCredentials")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  flow: PiActiveFlow,
  req: ProviderAuthRespondInput,
) {
  if (req.response.type !== "credentials") {
    return yield* failAuthSetup(
      ctx,
      "respond",
      flow.methodSpec.kind === "custom_endpoint"
        ? "Expected custom endpoint configuration fields."
        : "Expected API key credentials.",
    );
  }
  let message: string;
  if (flow.methodSpec.kind === "custom_endpoint") {
    const parsed = parseCustomEndpointCredentials(
      ctx.instanceId,
      flow.methodSpec.providerId,
      req.response.values,
    );
    if (isProviderSetupError(parsed)) return yield* parsed;
    yield* commitAuthChange(ctx, {
      stopSessions: flow.stopSessions,
      operation: "respond",
      mutation: upsertPiCustomEndpoint(ctx.agentDir, parsed),
      secrets: parsed.apiKey ? [parsed.apiKey] : [],
      flow,
    });
    message = `Configured custom endpoint "${parsed.providerId}" (${parsed.model.id}).`;
  } else {
    const parsed = parseApiKeyCredentials(
      ctx.instanceId,
      flow.methodSpec.providerId,
      req.response.values,
    );
    if (isProviderSetupError(parsed)) return yield* parsed;
    yield* commitAuthChange(ctx, {
      stopSessions: flow.stopSessions,
      operation: "respond",
      mutation: savePiApiKey(ctx.agentDir, parsed.providerId, parsed.apiKey),
      secrets: [parsed.apiKey],
      flow,
    });
    message = `Saved API key for ${parsed.providerId}.`;
  }
  yield* Ref.update(ctx.activeFlowRef, (cur) => (cur === flow ? null : cur));
  const succeeded: ProviderAuthState = {
    ...makeIdleAuthState(ctx.instanceId, yield* readPiAuthCatalog(ctx), message),
    phase: "succeeded",
  };
  yield* Deferred.succeed(flow.settledDeferred, succeeded).pipe(Effect.ignore);
  yield* publishAuthBroadcast(ctx, ownerSessionId, succeeded);
  yield* Scope.close(flow.flowScope, Exit.void).pipe(Effect.ignore);
  return succeeded;
});

const respondAuthFlow = Effect.fn("PiAuthController.respond")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  req: ProviderAuthRespondInput,
) {
  const flow = yield* requireOwnedAuthFlow(ctx, ownerSessionId, req.flowId, "respond");
  if (flow.interactionId !== req.interactionId) {
    return yield* failAuthSetup(ctx, "respond", "This sign-in prompt is no longer active.");
  }
  return flow.methodSpec.kind !== "oauth"
    ? yield* respondCredentialSubmission(ctx, ownerSessionId, flow, req)
    : yield* respondOAuthInteraction(ctx, ownerSessionId, flow, req);
});

const removeAuthMethod = Effect.fn("PiAuthController.removeMethod")(function* (
  ctx: PiAuthRuntimeContext,
  methodId: string,
  stopSessions: Effect.Effect<void, ProviderSetupError> | undefined,
) {
  if ((yield* Ref.get(ctx.changingRef)) || ctx.dirLock.changingCount > 0) {
    return yield* failAuthSetup(
      ctx,
      "removeMethod",
      "Another credential update is already in progress. Try again.",
    );
  }
  const target = parseRemovalTarget(methodId);
  if (target === null)
    return yield* failAuthSetup(ctx, "removeMethod", "Unknown Pi provider method.");
  yield* commitAuthChange(ctx, {
    stopSessions: stopSessions ?? Effect.void,
    operation: "removeMethod",
    closeExistingFlow: true,
    preCheck: Effect.gen(function* () {
      const [authRecord, modelProviderIds] = yield* Effect.all([
        readPiAuthFile(ctx.agentDir),
        readPiModelsProviderIds(ctx.agentDir),
      ]);
      const hasCredential = Object.hasOwn(authRecord, target.providerId);
      const hasCustom = modelProviderIds.has(target.providerId);
      if (target.kind === "custom_endpoint" && !hasCustom && !hasCredential) {
        return yield* failAuthSetup(
          ctx,
          "removeMethod",
          `Custom endpoint "${target.providerId}" is not configured.`,
        );
      }
      if (target.kind === "credential" && !hasCredential) {
        return yield* failAuthSetup(
          ctx,
          "removeMethod",
          `No stored credentials found for "${target.providerId}".`,
        );
      }
    }),
    mutation:
      target.kind === "custom_endpoint"
        ? removePiCustomEndpoint(ctx.agentDir, target.providerId).pipe(Effect.asVoid)
        : deletePiCredential(ctx.agentDir, target.providerId).pipe(Effect.asVoid),
  });
  const nextState = makeIdleAuthState(
    ctx.instanceId,
    yield* readPiAuthCatalog(ctx),
    target.kind === "custom_endpoint"
      ? `Removed custom endpoint "${target.providerId}".`
      : `Removed credentials for ${target.providerId}.`,
  );
  yield* publishAuthBroadcast(ctx, null, nextState);
  return nextState;
});

const logoutAuth = Effect.fn("PiAuthController.logout")(function* (
  ctx: PiAuthRuntimeContext,
  stopSessions: Effect.Effect<void, ProviderSetupError>,
) {
  if ((yield* Ref.get(ctx.changingRef)) || ctx.dirLock.changingCount > 0) {
    return yield* failAuthSetup(
      ctx,
      "logout",
      "Another credential update is already in progress. Try again.",
    );
  }
  yield* commitAuthChange(ctx, {
    stopSessions,
    operation: "logout",
    closeExistingFlow: true,
    mutation: clearAllPiCredentials(ctx.agentDir),
  });
  const nextState = makeIdleAuthState(
    ctx.instanceId,
    yield* readPiAuthCatalog(ctx),
    "Signed out of Pi credentials.",
  );
  yield* publishAuthBroadcast(ctx, null, nextState);
  return nextState;
});

const invalidateAuth = Effect.fn("PiAuthController.invalidate")(function* (
  ctx: PiAuthRuntimeContext,
) {
  yield* closeActiveFlow(ctx, yield* Ref.getAndSet(ctx.activeFlowRef, null));
  yield* ctx.accessGate.closeAll;
  yield* ctx.snapshot.refresh;
  yield* publishAuthBroadcast(
    ctx,
    null,
    makeIdleAuthState(ctx.instanceId, yield* readPiAuthCatalog(ctx)),
  );
});

const refreshAuthMethods = Effect.fn("PiAuthController.refreshMethods")(function* (
  ctx: PiAuthRuntimeContext,
) {
  yield* ctx.snapshot.refresh;
  const catalog = yield* readPiAuthCatalog(ctx);
  const active = yield* Ref.get(ctx.activeFlowRef);
  yield* publishAuthBroadcast(
    ctx,
    active?.ownerSessionId ?? null,
    projectFlowForOwner(ctx.instanceId, active?.ownerSessionId ?? "", catalog, active),
  );
});

const openAuthSubscription = Effect.fn("PiAuthController.subscribe")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
) {
  const subscription = yield* PubSub.subscribe(ctx.changesPubSub);
  const [catalog, active] = yield* Effect.all([readPiAuthCatalog(ctx), Ref.get(ctx.activeFlowRef)]);
  const initial = projectFlowForOwner(ctx.instanceId, ownerSessionId, catalog, active);
  return Stream.concat(
    Stream.succeed(initial),
    Stream.fromSubscription(subscription).pipe(
      Stream.map((broadcast): ProviderAuthState => {
        if (broadcast.ownerSessionId === null || broadcast.ownerSessionId === ownerSessionId) {
          return broadcast.state;
        }
        const { methods, catalogStatus } = broadcast.state;
        return makeIdleAuthState(
          ctx.instanceId,
          catalogStatus === "unavailable"
            ? { catalogStatus }
            : { catalogStatus: "ready", methods: methods ?? [] },
        );
      }),
    ),
  ).pipe(Stream.changesWith((a, b) => Equal.equals(a, b)));
});

export const makePiAuthController = Effect.fn("PiAuthController.make")(function* (
  input: MakePiAuthControllerInput,
): Effect.fn.Return<
  ProviderAuthController,
  never,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> {
  const pathService = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const dirLocks = yield* PiAgentDirLocks;
  const dirKey = normalizeAgentDirKey(pathService, platform, input.agentDir);
  const dirLock = yield* Effect.acquireRelease(
    Effect.sync(() => acquireAgentDirLock(dirLocks, dirKey)),
    () => Effect.sync(() => releaseAgentDirLock(dirLocks, dirKey)),
  );
  const changingRef = yield* Ref.make(false);
  const ctx: PiAuthRuntimeContext = {
    instanceId: input.instanceId,
    agentDir: input.agentDir,
    probeCwd: input.probeCwd,
    snapshot: input.snapshot,
    oauthRunner: input.oauthRunner ?? runPiModelRuntimeOAuth,
    controllerScope: yield* Effect.scope,
    services: yield* Effect.context<FileSystem.FileSystem | Path.Path>(),
    dirLock,
    writeSemaphore: dirLock.semaphore,
    changingRef,
    activeFlowRef: yield* Ref.make<PiActiveFlow | null>(null),
    accessGate: makeAccessGate(input.instanceId, changingRef, dirLock),
    changesPubSub: yield* Effect.acquireRelease(
      PubSub.unbounded<PiAuthBroadcast>(),
      PubSub.shutdown,
    ),
  };

  return {
    credentialBinding: { owner: "provider", key: dirKey },
    isChangingCredentials: Ref.get(ctx.changingRef),
    withAccess: ctx.accessGate.withAccess,
    invalidate: invalidateAuth(ctx),
    refreshMethods: refreshAuthMethods(ctx),
    start: (
      ownerSessionId,
      stopSessions,
      methodId,
      _returnUrl,
      callbackMode,
      onCredentialsChanged,
    ) =>
      startAuthFlow(
        ctx,
        ownerSessionId,
        stopSessions,
        methodId,
        callbackMode,
        onCredentialsChanged,
      ),
    respond: (ownerSessionId, req) => respondAuthFlow(ctx, ownerSessionId, req),
    complete: (ownerSessionId, req) => completeOAuthCallback(ctx, ownerSessionId, req),
    cancel: (ownerSessionId, flowId) => cancelActiveAuthFlow(ctx, ownerSessionId, flowId),
    removeMethod: (methodId, stopSessions) => removeAuthMethod(ctx, methodId, stopSessions),
    logout: (stopSessions) => logoutAuth(ctx, stopSessions),
    subscribe: (ownerSessionId) => Stream.unwrap(openAuthSubscription(ctx, ownerSessionId)),
    isLogoutPrompt: (text, hasAttachments) =>
      !hasAttachments && text.trim().toLowerCase() === "/logout",
  } satisfies ProviderAuthController;
});
