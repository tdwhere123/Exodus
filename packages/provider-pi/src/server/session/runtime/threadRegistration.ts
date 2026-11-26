import { type OrchestrationV2ProviderThread } from "@exodus/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import {
  piRecordField as recordField,
  piRecordString as recordString,
} from "../../protocol/rpc.ts";
import { piSessionTreeCursor } from "../../session/sessionTree.ts";
import { captureSelectionBaseline } from "../../execution/modelSelection.ts";
import { providerRef } from "../../execution/streamProjection.ts";
import type { PiSessionRpc } from "./sessionRpc.ts";
import { PI_PROVIDER, PI_SESSION_TIMEOUT_MS, type PiSessionCore } from "./sessionCore.ts";

type SessionCore = Pick<
  PiSessionCore,
  | "rollbackBarrier"
  | "threadState"
  | "pendingWake"
  | "registrationAttempted"
  | "initialActivationPending"
  | "cwd"
  | "lastNativeThreadId"
  | "selectionState"
  | "appliedSessionName"
  | "sessionFileInCwd"
  | "sessionTreeCursor"
  | "emit"
  | "registrationInProgress"
  | "input"
  | "instanceId"
  | "protocolError"
  | "path"
  | "idAllocator"
>;

type Dependencies = {
  readonly request: PiSessionRpc["request"];
  readonly lifecycleRequest: PiSessionRpc["lifecycleRequest"];
};

export class PiThreadRegistration {
  private readonly core: SessionCore;
  private readonly dependencies: Dependencies;

  constructor(core: SessionCore, dependencies: Dependencies) {
    this.core = core;
    this.dependencies = dependencies;
  }

  private readonly activateNativeSession = Effect.fnUntraced(
    { self: this },
    function* (this: PiThreadRegistration, existing: OrchestrationV2ProviderThread | undefined) {
      const self = this;
      const resumeId = existing?.nativeThreadRef?.nativeId;
      const needsNewSession = resumeId == null && self.core.registrationAttempted;
      self.core.registrationAttempted = true;
      // This probe replaces switch_session as a resume's first request, so it keeps the lifecycle deadline.
      // It also recovers a failed spawn session before lifecycleRequest offers to its dead queue.
      let stateData =
        resumeId != null || self.core.initialActivationPending
          ? yield* self.dependencies.request({ type: "get_state" }, PI_SESSION_TIMEOUT_MS)
          : undefined;
      const liveSessionFile = recordString(stateData, "sessionFile");
      // Switching replaces the session and reloads extensions, so keep an already attached file.
      const alreadyOnResumeFile =
        resumeId != null &&
        liveSessionFile !== undefined &&
        self.core.path.resolve(self.core.cwd, liveSessionFile) ===
          self.core.path.resolve(self.core.cwd, resumeId);
      if (!alreadyOnResumeFile && (resumeId != null || needsNewSession)) {
        if (self.core.pendingWake !== null) {
          return yield* self.core.protocolError(
            "Cannot switch Pi threads while native work is awaiting a turn",
          );
        }
        self.core.lastNativeThreadId = resumeId ?? self.core.lastNativeThreadId;
        // Failed lifecycle operations can still change native sessions; invalidate bindings and defaults.
        self.core.threadState = null;
        self.core.selectionState.appliedModel = null;
        self.core.selectionState.appliedThinking = null;
        self.core.appliedSessionName = null;
        self.core.selectionState.baselineModel = null;
        self.core.selectionState.baselineThinking = null;
        self.core.selectionState.contextWindow = null;
        const result = yield* self.dependencies.lifecycleRequest(
          resumeId != null && existing !== undefined
            ? {
                type: "switch_session",
                sessionPath: yield* self.core.sessionFileInCwd(resumeId, existing.createdAt),
              }
            : { type: "new_session" },
        );
        if (recordField(result, "cancelled") === true) {
          return yield* self.core.protocolError("A Pi extension cancelled the session switch");
        }
        stateData = undefined;
      }
      stateData ??= yield* self.dependencies.request({ type: "get_state" });
      yield* captureSelectionBaseline(
        self.dependencies.request,
        self.core.selectionState,
        stateData,
      );
      // switch_session accepts a file path, not Pi's display session UUID.
      const nativeId = recordString(stateData, "sessionFile");
      if (nativeId === undefined) {
        return yield* self.core.protocolError(
          "get_state returned no persisted sessionFile",
          stateData,
        );
      }
      if (needsNewSession && nativeId === self.core.lastNativeThreadId) {
        return yield* self.core.protocolError("Pi did not create a distinct session file");
      }
      self.core.lastNativeThreadId = nativeId;
      return { nativeId, resumeId, needsNewSession };
    },
  );

  readonly registerThread = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiThreadRegistration,
      threadInput: ProviderAdapter.ProviderAdapterV2EnsureThreadInput,
      publish = true,
    ) {
      const self = this;
      if (self.core.rollbackBarrier !== null)
        return yield* self.core.protocolError("Cannot register a Pi thread during rollback");
      if (self.core.threadState !== null && self.core.threadState.activeTurn !== null) {
        return yield* self.core.protocolError("Cannot register a Pi thread while a turn is active");
      }
      if (self.core.pendingWake !== null) {
        const state = self.core.threadState;
        if (
          state !== null &&
          state === self.core.pendingWake.state &&
          state.providerThread.appThreadId === threadInput.threadId &&
          (threadInput.existingProviderThread === undefined ||
            threadInput.existingProviderThread.nativeThreadRef?.nativeId ===
              state.providerThread.nativeThreadRef?.nativeId)
        )
          return state.providerThread;
        return yield* self.core.protocolError(
          "Cannot switch Pi threads while native work is awaiting a turn",
        );
      }
      const existing = threadInput.existingProviderThread;
      const { nativeId, resumeId, needsNewSession } = yield* self.activateNativeSession(existing);
      const createdAt = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread =
        existing !== undefined
          ? {
              ...existing,
              providerSessionId: self.core.input.providerSessionId,
              nativeThreadRef: providerRef(nativeId),
              ...(needsNewSession ? { nativeConversationHeadRef: null, contextUsage: null } : {}),
              status: "idle",
              updatedAt: createdAt,
            }
          : {
              id: self.core.idAllocator.derive.providerThread({
                driver: PI_PROVIDER,
                nativeThreadId: nativeId,
              }),
              driver: PI_PROVIDER,
              providerInstanceId: self.core.instanceId,
              providerSessionId: self.core.input.providerSessionId,
              appThreadId: threadInput.threadId,
              ownerNodeId: null,
              nativeThreadRef: providerRef(nativeId),
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              pendingBackgroundTasks: [],
              createdAt,
              updatedAt: createdAt,
            };
      if (
        self.core.threadState !== null &&
        self.core.threadState.providerThread.id === providerThread.id &&
        self.core.threadState.providerThread.appThreadId === threadInput.threadId &&
        self.core.threadState.providerThread.nativeThreadRef?.nativeId === resumeId
      ) {
        // A wake arriving during the reads still owns this same-session binding.
        self.core.threadState.providerThread = providerThread;
      } else {
        if (self.core.pendingWake !== null) {
          return yield* self.core.protocolError(
            "Cannot switch Pi threads while native work is awaiting a turn",
          );
        }
        self.core.threadState = {
          providerThread,
          activeTurn: null,
          supersededSessionFiles: new Set(),
        };
      }
      const baselineEntries = yield* self.dependencies
        .request({ type: "get_entries" })
        .pipe(Effect.orElseSucceed(() => undefined));
      self.core.sessionTreeCursor = piSessionTreeCursor(baselineEntries);
      if (publish)
        yield* self.core.emit({
          type: "provider_thread.updated",
          driver: PI_PROVIDER,
          providerThread,
        });
      return providerThread;
    },
    (effect) =>
      Effect.acquireUseRelease(
        Effect.suspend(() => {
          if (this.core.registrationInProgress)
            return this.core.protocolError("Cannot register a Pi thread during registration");
          this.core.registrationInProgress = true;
          return Effect.void;
        }),
        () => effect,
        () =>
          Effect.sync(() => {
            this.core.registrationInProgress = false;
          }),
      ),
  );

  readonly ensureThread: NonNullable<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["ensureThread"]
  > = (threadInput) =>
    this.registerThread(threadInput).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapter.ProviderAdapterEnsureThreadError({
            driver: PI_PROVIDER,
            threadId: threadInput.threadId,
            cause,
          }),
      ),
    );

  readonly resumeThread: NonNullable<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
  > = (threadInput) =>
    this.registerThread({
      threadId:
        threadInput.threadId ?? threadInput.providerThread.appThreadId ?? this.core.input.threadId,
      modelSelection: threadInput.modelSelection ?? this.core.input.modelSelection,
      runtimePolicy: threadInput.runtimePolicy ?? this.core.input.runtimePolicy,
      existingProviderThread: threadInput.providerThread,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderAdapter.ProviderAdapterResumeThreadError({
            driver: PI_PROVIDER,
            providerSessionId: this.core.input.providerSessionId,
            providerThreadId: threadInput.providerThread.id,
            cause,
          }),
      ),
    );
}
