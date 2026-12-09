import {
  ProviderSetupError,
  type ProviderAuthRespondInput,
  type ProviderAuthState,
} from "@exodus/contracts/execution";
import type { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ProviderAuthController } from "@exodus/provider-core/server/auth";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  buildPiAuthMethods,
  sanitizeAuthErrorDetail,
  type PiAuthMethodSpec,
} from "./authCatalog.ts";
import {
  applyOAuthUiEventToFlow,
  extractOAuthPromptResponse,
  makeIdleAuthState,
  projectFlowForOwner,
  recordSubmittedCallbackSecrets,
  type PiAuthCatalog,
  type PiFlowBodyState,
  type PiPendingPromptHandle,
} from "./authForms.ts";
import { readPiAuthMetadata, readPiModelsSummary } from "./authStorage.ts";
import {
  PiOAuthFlowError,
  type PiOAuthLoginRunner,
  type PiOAuthLoginUiEvent,
} from "./oauthFlow.ts";

const isProviderSetupError = Schema.is(ProviderSetupError);

export interface PiActiveFlow {
  readonly flowId: string;
  readonly ownerSessionId: string;
  readonly methodSpec: PiAuthMethodSpec;
  readonly interactionId: string;
  readonly stopSessions: Effect.Effect<void, ProviderSetupError>;
  readonly onCredentialsChanged: Effect.Effect<void>;
  readonly flowScope: Scope.Closeable;
  readonly firstInteractionDeferred: Deferred.Deferred<void>;
  readonly settledDeferred: Deferred.Deferred<ProviderAuthState>;
  readonly submittedSecrets: Set<string>;
  eventsQueue: Queue.Queue<PiOAuthLoginUiEvent> | null;
  pendingPrompt: PiPendingPromptHandle | null;
  queuedManualCode: string | null;
  committing: boolean;
  cancelled: boolean;
  wroteAuthFile: boolean;
  state: PiFlowBodyState;
}

export interface PiAuthBroadcast {
  readonly ownerSessionId: string | null;
  readonly state: ProviderAuthState;
}

export interface PiAuthAccessGate {
  readonly withAccess: NonNullable<ProviderAuthController["withAccess"]>;
  readonly closeAll: Effect.Effect<void>;
}

export interface PiAgentDirLockEntry {
  readonly semaphore: Semaphore.Semaphore;
  refCount: number;
  changingCount: number;
}

export interface PiAuthRuntimeContext {
  readonly instanceId: ProviderInstanceId;
  readonly agentDir: string;
  readonly probeCwd: string;
  readonly snapshot: { readonly refresh: Effect.Effect<unknown> };
  readonly oauthRunner: PiOAuthLoginRunner;
  readonly controllerScope: Scope.Scope;
  readonly services: Context.Context<FileSystem.FileSystem | Path.Path>;
  readonly dirLock: PiAgentDirLockEntry;
  readonly writeSemaphore: Semaphore.Semaphore;
  readonly changingRef: Ref.Ref<boolean>;
  readonly activeFlowRef: Ref.Ref<PiActiveFlow | null>;
  readonly accessGate: PiAuthAccessGate;
  readonly changesPubSub: PubSub.PubSub<PiAuthBroadcast>;
}

export const failAuthSetup = (ctx: PiAuthRuntimeContext, operation: string, detail: string) =>
  new ProviderSetupError({ instanceId: ctx.instanceId, operation, detail });

const mapSetupError = (
  ctx: PiAuthRuntimeContext,
  operation: string,
  secrets: ReadonlyArray<string>,
  cause: unknown,
) =>
  isProviderSetupError(cause)
    ? cause
    : failAuthSetup(ctx, operation, sanitizeAuthErrorDetail(cause, secrets));

export const readPiAuthCatalog = Effect.fn("PiAuthController.readCatalog")(function* (
  ctx: PiAuthRuntimeContext,
): Effect.fn.Return<PiAuthCatalog> {
  return yield* Effect.all([
    readPiAuthMetadata(ctx.agentDir),
    readPiModelsSummary(ctx.agentDir),
  ]).pipe(
    Effect.provideContext(ctx.services),
    Effect.match({
      onFailure: (): PiAuthCatalog => ({ catalogStatus: "unavailable" }),
      onSuccess: ([credentials, customProviders]): PiAuthCatalog => ({
        catalogStatus: "ready",
        methods: buildPiAuthMethods(credentials, customProviders),
      }),
    }),
  );
});

export const publishAuthBroadcast = Effect.fn("PiAuthController.publishBroadcast")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string | null,
  state: ProviderAuthState,
) {
  yield* PubSub.publish(ctx.changesPubSub, { ownerSessionId, state });
});

export const registerFlowFinalizer = Effect.fn("PiAuthController.registerFlowFinalizer")(function* (
  ctx: PiAuthRuntimeContext,
  flow: PiActiveFlow,
) {
  yield* Scope.addFinalizer(
    flow.flowScope,
    Effect.gen(function* () {
      flow.pendingPrompt?.reject(new Error("Sign-in cancelled."));
      flow.pendingPrompt = null;
      if (flow.eventsQueue !== null) yield* Queue.shutdown(flow.eventsQueue).pipe(Effect.ignore);
      yield* Ref.update(ctx.activeFlowRef, (cur) => (cur === flow ? null : cur));
      yield* Deferred.succeed(flow.firstInteractionDeferred, undefined).pipe(Effect.ignore);
      if (!(yield* Deferred.isDone(flow.settledDeferred))) {
        flow.cancelled = true;
        const catalog = yield* readPiAuthCatalog(ctx);
        const cancelledState: ProviderAuthState = {
          ...makeIdleAuthState(ctx.instanceId, catalog, "Sign-in cancelled."),
          phase: "cancelled",
        };
        yield* Deferred.succeed(flow.settledDeferred, cancelledState).pipe(Effect.ignore);
      }
    }),
  );
});

export const closeActiveFlow = Effect.fn("PiAuthController.closeActiveFlow")(function* (
  _ctx: PiAuthRuntimeContext,
  flow: PiActiveFlow | null,
) {
  if (flow === null) return;
  flow.cancelled = true;
  flow.pendingPrompt?.reject(new Error("Sign-in cancelled."));
  flow.pendingPrompt = null;
  yield* Scope.close(flow.flowScope, Exit.void).pipe(Effect.ignore);
});

export const requireOwnedAuthFlow = Effect.fn("PiAuthController.requireOwnedFlow")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  flowId: string,
  operation: string,
) {
  const flow = yield* Ref.get(ctx.activeFlowRef);
  if (flow === null || flow.ownerSessionId !== ownerSessionId || flow.flowId !== flowId) {
    return yield* failAuthSetup(
      ctx,
      operation,
      "This sign-in belongs to another client or has expired.",
    );
  }
  return flow;
});

function createChangingTracker(ctx: PiAuthRuntimeContext, flow?: PiActiveFlow) {
  let marked = false;
  return {
    mark: Effect.sync(() => {
      marked = true;
      ctx.dirLock.changingCount += 1;
    }).pipe(Effect.andThen(Ref.set(ctx.changingRef, true))),
    clear: Effect.suspend(() => {
      if (!marked) return Effect.void;
      marked = false;
      if (flow) flow.committing = false;
      ctx.dirLock.changingCount = Math.max(0, ctx.dirLock.changingCount - 1);
      return Ref.set(ctx.changingRef, false);
    }),
  };
}

const ensureFlowClaimable = Effect.fnUntraced(function* (
  ctx: PiAuthRuntimeContext,
  operation: string,
  flow: PiActiveFlow | undefined,
  checkCommitting: boolean,
) {
  if (!flow) return;
  const active = yield* Ref.get(ctx.activeFlowRef);
  if (active !== flow || flow.cancelled || (checkCommitting && flow.committing)) {
    return yield* failAuthSetup(
      ctx,
      operation,
      flow.cancelled
        ? "Sign-in cancelled."
        : "This sign-in is already being completed or has expired.",
    );
  }
});

const claimAndPrepareCommit = Effect.fn("PiAuthController.claimAndPrepareCommit")(function* (
  ctx: PiAuthRuntimeContext,
  input: {
    readonly operation: string;
    readonly flow?: PiActiveFlow;
    readonly stopSessions: Effect.Effect<void, ProviderSetupError>;
    readonly restore: <A, E, R>(eff: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly markChanging: Effect.Effect<void>;
    readonly closeExistingFlow?: boolean;
  },
) {
  yield* ensureFlowClaimable(ctx, input.operation, input.flow, true);
  if (input.flow) input.flow.committing = true;
  if (input.closeExistingFlow) {
    yield* closeActiveFlow(ctx, yield* Ref.getAndSet(ctx.activeFlowRef, null));
  }
  yield* input.markChanging;
  yield* ctx.accessGate.closeAll;
  yield* input.restore(input.stopSessions);
  yield* ensureFlowClaimable(ctx, input.operation, input.flow, false);
});

export const commitAuthChange = Effect.fn("PiAuthController.commitCredentialChange")(function* <
  A,
  E,
>(
  ctx: PiAuthRuntimeContext,
  input: {
    readonly stopSessions: Effect.Effect<void, ProviderSetupError>;
    readonly operation: string;
    readonly mutation: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>;
    readonly secrets?: ReadonlyArray<string>;
    readonly flow?: PiActiveFlow;
    readonly preCheck?: Effect.Effect<
      void,
      ProviderSetupError | E,
      FileSystem.FileSystem | Path.Path
    >;
    readonly closeExistingFlow?: boolean;
  },
) {
  const secrets = input.secrets ?? [];
  return yield* ctx.writeSemaphore.withPermits(1)(
    Effect.uninterruptibleMask((restore) => {
      const tracker = createChangingTracker(ctx, input.flow);
      return Effect.gen(function* () {
        if (input.preCheck) {
          yield* restore(input.preCheck).pipe(
            Effect.provideContext(ctx.services),
            Effect.mapError((cause) => mapSetupError(ctx, input.operation, secrets, cause)),
          );
        }
        yield* claimAndPrepareCommit(ctx, {
          operation: input.operation,
          ...(input.flow ? { flow: input.flow } : {}),
          stopSessions: input.stopSessions,
          restore,
          markChanging: tracker.mark,
          ...(input.closeExistingFlow ? { closeExistingFlow: true } : {}),
        });
        const result = yield* restore(input.mutation).pipe(
          Effect.provideContext(ctx.services),
          Effect.mapError((cause) => mapSetupError(ctx, input.operation, secrets, cause)),
        );
        if (input.flow)
          yield* Ref.update(ctx.activeFlowRef, (cur) => (cur === input.flow ? null : cur));
        yield* ctx.snapshot.refresh;
        return result;
      }).pipe(Effect.ensuring(tracker.clear));
    }),
  );
});

const applyOAuthUiEvent = Effect.fn("PiAuthController.applyOAuthUiEvent")(function* (
  ctx: PiAuthRuntimeContext,
  flow: PiActiveFlow,
  event: PiOAuthLoginUiEvent,
) {
  if ((yield* Ref.get(ctx.activeFlowRef)) !== flow) return;
  const expiresAt =
    event.type === "deviceCode" && event.expiresInSeconds !== undefined
      ? DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: event.expiresInSeconds }))
      : null;
  const outcome = applyOAuthUiEventToFlow(flow, event, expiresAt);
  if (outcome.firstInteraction)
    yield* Deferred.succeed(flow.firstInteractionDeferred, undefined).pipe(Effect.ignore);
  if (!outcome.broadcast) return;
  const catalog = yield* readPiAuthCatalog(ctx);
  yield* publishAuthBroadcast(
    ctx,
    flow.ownerSessionId,
    projectFlowForOwner(ctx.instanceId, flow.ownerSessionId, catalog, flow),
  );
});

const completeOAuthRun = Effect.fn("PiAuthController.completeOAuthRun")(function* (
  ctx: PiAuthRuntimeContext,
  flow: PiActiveFlow,
  error?: { readonly message: string; readonly cancelled: boolean },
) {
  if (error === undefined || flow.wroteAuthFile) {
    yield* ctx.snapshot.refresh;
    yield* flow.onCredentialsChanged;
  }
  const catalog = yield* readPiAuthCatalog(ctx);
  const message =
    error === undefined
      ? `Signed in to ${flow.methodSpec.providerId}.`
      : sanitizeAuthErrorDetail(error.message, Array.from(flow.submittedSecrets));
  const state: ProviderAuthState = {
    ...makeIdleAuthState(ctx.instanceId, catalog, message),
    phase: error === undefined ? "succeeded" : error.cancelled ? "cancelled" : "failed",
  };
  const wasActive = yield* Ref.modify(ctx.activeFlowRef, (cur) =>
    cur === flow ? ([true, null] as const) : ([false, cur] as const),
  );
  if (wasActive) yield* publishAuthBroadcast(ctx, flow.ownerSessionId, state);
  yield* Deferred.succeed(flow.firstInteractionDeferred, undefined).pipe(Effect.ignore);
  yield* Deferred.succeed(flow.settledDeferred, state).pipe(Effect.ignore);
  yield* Scope.close(flow.flowScope, Exit.void).pipe(
    Effect.ignore,
    Effect.forkIn(ctx.controllerScope),
  );
});

export const launchOAuthFlow = Effect.fn("PiAuthController.launchOAuthFlow")(function* (
  ctx: PiAuthRuntimeContext,
  flow: PiActiveFlow,
) {
  const events = yield* Queue.unbounded<PiOAuthLoginUiEvent>();
  flow.eventsQueue = events;
  yield* Stream.fromQueue(events).pipe(
    Stream.runForEach((event) => applyOAuthUiEvent(ctx, flow, event)),
    Effect.ignore,
    Effect.forkIn(flow.flowScope),
  );
  let usedOnBeforeCommit = false;
  const beforeCommitTracker = createChangingTracker(ctx, flow);
  const onBeforeCommit = ctx.writeSemaphore.withPermits(1)(
    Effect.uninterruptibleMask((restore) =>
      claimAndPrepareCommit(ctx, {
        operation: "complete",
        flow,
        stopSessions: flow.stopSessions,
        restore,
        markChanging: beforeCommitTracker.mark.pipe(
          Effect.andThen(
            Effect.sync(() => {
              usedOnBeforeCommit = true;
            }),
          ),
        ),
      }).pipe(Effect.onError(() => beforeCommitTracker.clear)),
    ),
  );
  yield* ctx
    .oauthRunner({
      agentDir: ctx.agentDir,
      probeCwd: ctx.probeCwd,
      providerId: flow.methodSpec.providerId!,
      variant: flow.methodSpec.kind === "oauth" ? flow.methodSpec.variant : "browser",
      writeLock: ctx.writeSemaphore,
      onEvent: (event) => Queue.offerUnsafe(events, event),
      onBeforeCommit,
      commitCredentialWrite: (writeEffect) =>
        Effect.uninterruptibleMask((restore) => {
          const tracker = createChangingTracker(ctx, flow);
          return claimAndPrepareCommit(ctx, {
            operation: "complete",
            flow,
            stopSessions: flow.stopSessions,
            restore,
            markChanging: tracker.mark,
          }).pipe(
            Effect.andThen(writeEffect.pipe(Effect.provideContext(ctx.services))),
            Effect.ensuring(tracker.clear),
          );
        }),
      onAuthFileWritten: () => {
        flow.wroteAuthFile = true;
      },
      getExtraSecrets: () => Array.from(flow.submittedSecrets),
    })
    .pipe(
      Effect.provideContext(ctx.services),
      Effect.timeoutOption("10 minutes"),
      Effect.flatMap((result) =>
        Option.isSome(result)
          ? Effect.void
          : Effect.fail(
              new PiOAuthFlowError({
                detail: "Sign-in timed out after 10 minutes. Start sign-in again.",
                cancelled: false,
              }),
            ),
      ),
      Effect.ensuring(
        Effect.suspend(() => (usedOnBeforeCommit ? beforeCommitTracker.clear : Effect.void)),
      ),
      Effect.matchEffect({
        onSuccess: () => completeOAuthRun(ctx, flow),
        onFailure: (error) => completeOAuthRun(ctx, flow, error),
      }),
      Effect.forkIn(flow.flowScope),
    );
});

export const cancelActiveAuthFlow = Effect.fn("PiAuthController.cancel")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  flowId: string,
) {
  const flow = yield* requireOwnedAuthFlow(ctx, ownerSessionId, flowId, "cancel");
  flow.cancelled = true;
  yield* Ref.update(ctx.activeFlowRef, (cur) => (cur === flow ? null : cur));
  yield* closeActiveFlow(ctx, flow);
  const cancelled: ProviderAuthState = {
    ...makeIdleAuthState(ctx.instanceId, yield* readPiAuthCatalog(ctx), "Sign-in cancelled."),
    phase: "cancelled",
  };
  yield* publishAuthBroadcast(ctx, ownerSessionId, cancelled);
  return cancelled;
});

const awaitOAuthSettlement = Effect.fn("PiAuthController.awaitSettlement")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  flow: PiActiveFlow,
  operation: "respond" | "complete",
  timeout: "15 seconds" | "30 seconds",
) {
  flow.state = {
    ...flow.state,
    phase: "verifying",
    interaction: null,
    message: "Completing sign-in...",
  };
  yield* publishAuthBroadcast(
    ctx,
    ownerSessionId,
    projectFlowForOwner(ctx.instanceId, ownerSessionId, yield* readPiAuthCatalog(ctx), flow),
  );
  const settled = yield* Deferred.await(flow.settledDeferred).pipe(Effect.timeoutOption(timeout));
  if (Option.isSome(settled)) {
    if (settled.value.phase === "failed") {
      return yield* failAuthSetup(
        ctx,
        operation,
        sanitizeAuthErrorDetail(
          settled.value.message ?? "Sign-in failed.",
          Array.from(flow.submittedSecrets),
        ),
      );
    }
    return settled.value;
  }
  return projectFlowForOwner(
    ctx.instanceId,
    ownerSessionId,
    yield* readPiAuthCatalog(ctx),
    yield* Ref.get(ctx.activeFlowRef),
  );
});

export const respondOAuthInteraction = Effect.fn("PiAuthController.respondOAuth")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  flow: PiActiveFlow,
  req: ProviderAuthRespondInput,
) {
  if (req.response.type === "browser") {
    if (req.response.action === "decline")
      return yield* cancelActiveAuthFlow(ctx, ownerSessionId, req.flowId);
    return projectFlowForOwner(ctx.instanceId, ownerSessionId, yield* readPiAuthCatalog(ctx), flow);
  }
  const pending = flow.pendingPrompt;
  if (!pending)
    return yield* failAuthSetup(ctx, "respond", "This sign-in flow is not awaiting prompt input.");
  const value = extractOAuthPromptResponse(ctx.instanceId, pending, req.response);
  if (typeof value !== "string") return yield* value;
  if (pending.kind === "secret" || pending.kind === "manual_code")
    recordSubmittedCallbackSecrets(flow.submittedSecrets, value);
  flow.pendingPrompt = null;
  pending.resolve(value);
  return yield* awaitOAuthSettlement(ctx, ownerSessionId, flow, "respond", "15 seconds");
});

export const completeOAuthCallback = Effect.fn("PiAuthController.complete")(function* (
  ctx: PiAuthRuntimeContext,
  ownerSessionId: string,
  req: { readonly flowId: string; readonly callbackUrl: string },
) {
  const flow = yield* requireOwnedAuthFlow(ctx, ownerSessionId, req.flowId, "complete");
  if (
    flow.methodSpec.kind !== "oauth" ||
    (flow.pendingPrompt === null && flow.state.interaction?.type !== "browser")
  ) {
    return yield* failAuthSetup(
      ctx,
      "complete",
      "This sign-in flow does not accept a callback URL.",
    );
  }
  const trimmed = req.callbackUrl.trim();
  recordSubmittedCallbackSecrets(flow.submittedSecrets, trimmed);
  const pending = flow.pendingPrompt;
  if (pending) {
    flow.pendingPrompt = null;
    pending.resolve(trimmed);
  } else {
    flow.queuedManualCode = trimmed;
  }
  return yield* awaitOAuthSettlement(ctx, ownerSessionId, flow, "complete", "30 seconds");
});
