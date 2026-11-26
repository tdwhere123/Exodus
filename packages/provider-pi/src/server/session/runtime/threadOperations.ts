import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
} from "../../protocol/rpc.ts";
import { piThreadSnapshot } from "../../session/connection.ts";
import {
  findHistoricalPiForkSession,
  piForkBoundary,
  piForkEntry,
  piSessionTreeCursor,
  preparePiForkSource,
  type PiForkThreadInput,
} from "../../session/sessionTree.ts";
import { contentText, providerRef } from "../../execution/streamProjection.ts";
import type { PiSessionRpc } from "./sessionRpc.ts";
import type { PiThreadRegistration } from "./threadRegistration.ts";
import type { PiSessionEventPump } from "./sessionEventPump.ts";
import { PI_PROVIDER, type PiSessionCore, type PiThreadState } from "./sessionCore.ts";

type SessionCore = Pick<PiSessionCore, "deps" | "lifecycle" | "state" | "updateProviderThread">;

type Dependencies = {
  readonly request: PiSessionRpc["request"];
  readonly lifecycleRequest: PiSessionRpc["lifecycleRequest"];
  readonly registerThread: PiThreadRegistration["registerThread"];
  readonly stopPendingWake: PiSessionEventPump["stopPendingWake"];
};

export class PiThreadOperations {
  private readonly core: SessionCore;
  private readonly dependencies: Dependencies;

  constructor(core: SessionCore, dependencies: Dependencies) {
    this.core = core;
    this.dependencies = dependencies;
  }

  readonly readThreadSnapshot: NonNullable<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["readThreadSnapshot"]
  > = Effect.fn("PiAdapter.readThreadSnapshot")(
    { self: this },
    function* (this: PiThreadOperations, snapshotInput) {
      const self = this;
      const state = self.core.state.threadState;
      const boundNativeId = state?.providerThread.nativeThreadRef?.nativeId;
      const wantedNativeId = snapshotInput.providerThread.nativeThreadRef?.nativeId;
      if (state === null || wantedNativeId == null || boundNativeId !== wantedNativeId) {
        return yield* self.core.deps.protocolError(
          "Pi snapshot requested for a thread this session does not host",
        );
      }
      // get_messages contains only the active branch; get_entries would leak abandoned branches into handoffs.
      const messagesData = yield* self.dependencies.request({ type: "get_messages" });
      const activeMessages = recordField(messagesData, "messages");
      const threadId = state.providerThread.appThreadId ?? self.core.deps.input.threadId;
      const messages = (Array.isArray(activeMessages) ? activeMessages : []).flatMap(
        (message, index) => {
          const role = recordString(message, "role");
          if (role !== "user" && role !== "assistant") return [];
          const text = contentText(recordField(message, "content"));
          if (text.length === 0) return [];
          const timestamp = recordNumber(message, "timestamp");
          const at = Option.getOrElse(
            DateTime.make(timestamp ?? Number.NaN),
            () => state.providerThread.createdAt,
          );
          return [
            {
              id: self.core.deps.idAllocator.derive.messageFromProviderItem({
                driver: PI_PROVIDER,
                nativeItemId: `${wantedNativeId}:snapshot-message:${index}`,
              }),
              threadId,
              runId: null,
              nodeId: null,
              role: role as "user" | "assistant",
              text,
              attachments: [],
              streaming: false,
              createdBy: role === "user" ? ("user" as const) : ("agent" as const),
              creationSource: "provider" as const,
              createdAt: at,
              updatedAt: at,
            },
          ];
        },
      );
      return {
        providerThread: state.providerThread,
        providerTurns: [],
        messages,
        runtimeRequests: [],
      };
    },
    (effect, snapshotInput) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
              driver: PI_PROVIDER,
              providerThreadId: snapshotInput.providerThread.id,
              cause,
            }),
        ),
      ),
  );

  private readonly installRollbackFork = Effect.fnUntraced(
    { self: this },
    function* (
      this: PiThreadOperations,
      state: PiThreadState,
      forkEntryId: string,
      barrier: NonNullable<PiSessionCore["state"]["rollbackBarrier"]>,
    ) {
      const self = this;
      const forkData = yield* self.dependencies.lifecycleRequest({
        type: "fork",
        entryId: forkEntryId,
      });
      if (recordField(forkData, "cancelled") === true)
        return yield* self.core.deps.protocolError("A Pi extension cancelled the session fork");
      const forkState = yield* self.dependencies.request({ type: "get_state" }).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            self.core.lifecycle.register(null);
          }),
        ),
      );
      const forkSessionFile = recordString(forkState, "sessionFile");
      if (forkSessionFile === undefined) {
        self.core.lifecycle.register(null);
        return yield* self.core.deps.protocolError(
          "Pi fork did not return a persisted session file",
        );
      }
      const entriesData = yield* self.dependencies
        .request({ type: "get_entries" })
        .pipe(Effect.orElseSucceed(() => undefined));
      const nextCursor = piSessionTreeCursor(entriesData);
      // RPC responses bypass the pump; drain prior native events before replacing their binding.
      const queued = yield* Queue.offer(self.core.state.connection.events, {
        type: "exodus.rollback_barrier",
        barrier,
      });
      if (!queued)
        return yield* self.core.deps.protocolError("Pi transport closed during rollback");
      yield* Deferred.await(barrier);
      return yield* self.core.deps.sessionEventPermit.withPermits(1)(
        Effect.gen(function* () {
          if (self.core.state.pendingWake !== null) {
            yield* self.dependencies.stopPendingWake(self.core.state.pendingWake);
            return yield* self.core.deps.protocolError(
              "Native Pi work started while rollback was changing the session",
            );
          }
          if (
            self.core.state.threadState !== state ||
            state.activeTurn !== null ||
            self.core.state.closed ||
            self.core.state.stopRequested
          )
            return yield* self.core.deps.protocolError(
              "Pi rollback ownership changed during its fork",
            );
          self.core.state.lastNativeThreadId = forkSessionFile;
          self.core.state.selectionState.appliedModel = null;
          self.core.state.selectionState.appliedThinking = null;
          self.core.state.appliedSessionName = null;
          self.core.state.sessionTreeCursor = nextCursor;
          yield* self.core.updateProviderThread(state, {
            nativeThreadRef: providerRef(forkSessionFile),
            nativeConversationHeadRef:
              nextCursor.lastKnownLeaf === null ? null : providerRef(nextCursor.lastKnownLeaf),
          });
          self.core.state.rollbackBarrier = null;
          return piThreadSnapshot(state.providerThread);
        }),
      );
    },
    Effect.onInterrupt(() => this.core.state.connection.terminate),
  );

  readonly rollbackThread: NonNullable<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["rollbackThread"]
  > = Effect.fn("PiAdapter.rollbackThread")(
    { self: this },
    function* (this: PiThreadOperations, rollbackInput) {
      const self = this;
      if (self.core.state.registrationInProgress)
        return yield* self.core.deps.protocolError(
          "Cannot roll back a Pi thread during registration",
        );
      // A fresh runtime (restart or idle release) must load the persisted session before forking.
      // Unpublished: the rollback service persists the returned snapshot.
      if (
        self.core.state.threadState === null &&
        rollbackInput.providerThread.nativeThreadRef?.nativeId != null
      ) {
        yield* self.dependencies.registerThread(
          {
            threadId: rollbackInput.providerThread.appThreadId ?? self.core.deps.input.threadId,
            modelSelection: self.core.deps.input.modelSelection,
            runtimePolicy: self.core.deps.input.runtimePolicy,
            existingProviderThread: rollbackInput.providerThread,
          },
          false,
        );
      }
      const state = self.core.state.threadState;
      if (state === null) {
        return yield* self.core.deps.protocolError("Pi session has no registered thread");
      }
      if (state.providerThread.id !== rollbackInput.providerThread.id) {
        return yield* self.core.deps.protocolError(
          "Pi rollback requested for a thread this session does not host",
        );
      }
      if (state.activeTurn !== null) {
        return yield* self.core.deps.protocolError("Cannot roll back while a Pi turn is active");
      }
      if (self.core.state.pendingWake !== null) {
        return yield* self.core.deps.protocolError(
          "Cannot roll back while native Pi work awaits a turn",
        );
      }
      const boundary = piForkBoundary(rollbackInput);
      if (boundary.type === "nothing") {
        return piThreadSnapshot(state.providerThread);
      }
      const forkEntryId = yield* piForkEntry(
        boundary,
        rollbackInput.providerThread.createdAt,
        self.dependencies.request({ type: "get_entries" }),
      );
      return yield* Effect.acquireUseRelease(
        self.core.deps.sessionEventPermit.withPermits(1)(
          Effect.gen(function* () {
            if (
              self.core.state.rollbackBarrier !== null ||
              self.core.state.registrationInProgress ||
              self.core.state.threadState !== state ||
              state.activeTurn !== null ||
              self.core.state.pendingWake !== null ||
              self.core.state.closed ||
              self.core.state.stopRequested
            )
              return yield* self.core.deps.protocolError(
                "Pi rollback ownership changed before its fork could start",
              );
            const barrier = yield* Deferred.make<
              void,
              ProviderAdapter.ProviderAdapterProtocolError
            >();
            self.core.state.rollbackBarrier = barrier;
            return barrier;
          }),
        ),
        (barrier) => self.installRollbackFork(state, forkEntryId, barrier),
        (barrier) =>
          Effect.sync(() => {
            if (self.core.state.rollbackBarrier === barrier) self.core.state.rollbackBarrier = null;
          }),
      );
    },
    (effect, rollbackInput) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapter.ProviderAdapterRollbackThreadError({
              driver: PI_PROVIDER,
              providerThreadId: rollbackInput.providerThread.id,
              checkpointId: rollbackInput.target.checkpointId,
              cause,
            }),
        ),
      ),
  );

  readonly forkThread: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["forkThread"]> =
    Effect.fn("PiAdapter.forkThread")(
      { self: this },
      function* (this: PiThreadOperations, forkInput: PiForkThreadInput) {
        const self = this;
        if (self.core.state.threadState?.activeTurn != null) {
          return yield* self.core.deps.protocolError("Cannot fork while a Pi turn is active");
        }
        const source = forkInput.sourceProviderThread;
        const strictNativeFork = forkInput.strictNativeFork === true;
        const { sessionFile, currentFile, boundary, allowHistoricalSearch } =
          yield* preparePiForkSource(forkInput).pipe(
            Effect.provideService(FileSystem.FileSystem, self.core.deps.fileSystem),
          );
        const nativeId = yield* self.core.deps
          .forkSessionIntoCwd(sessionFile, boundary, source.createdAt, strictNativeFork)
          .pipe(
            Effect.catchTags({
              PiRpcError: (error) => {
                if (
                  !allowHistoricalSearch ||
                  boundary.type !== "entry" ||
                  error.operation !== "fork" ||
                  error.detail !== "Invalid entry ID for forking"
                ) {
                  return Effect.fail(error);
                }
                return findHistoricalPiForkSession(currentFile, boundary).pipe(
                  Effect.provideService(FileSystem.FileSystem, self.core.deps.fileSystem),
                  Effect.provideService(Path.Path, self.core.deps.path),
                  Effect.flatMap((file) =>
                    file === undefined
                      ? Effect.fail(error)
                      : self.core.deps.forkSessionIntoCwd(file, boundary, source.createdAt),
                  ),
                );
              },
            }),
          );
        const now = yield* DateTime.now;
        const child = yield* self.dependencies.registerThread(
          {
            threadId: forkInput.targetThreadId,
            modelSelection: forkInput.modelSelection ?? self.core.deps.input.modelSelection,
            runtimePolicy: forkInput.runtimePolicy ?? self.core.deps.input.runtimePolicy,
            existingProviderThread: {
              ...source,
              id: self.core.deps.idAllocator.derive.providerThread({
                driver: PI_PROVIDER,
                nativeThreadId: nativeId,
              }),
              appThreadId: forkInput.targetThreadId,
              providerSessionId: self.core.deps.input.providerSessionId,
              providerInstanceId: self.core.deps.instanceId,
              ownerNodeId: forkInput.ownerNodeId ?? null,
              nativeThreadRef: providerRef(nativeId),
              nativeConversationHeadRef: null,
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              pendingBackgroundTasks: [],
              forkedFrom: {
                providerThreadId: source.id,
                ...(forkInput.providerTurnId === undefined
                  ? {}
                  : { providerTurnId: forkInput.providerTurnId }),
              },
              createdAt: now,
              updatedAt: now,
            },
          },
          false,
        );
        if (strictNativeFork && child.nativeThreadRef?.nativeId !== nativeId) {
          return yield* self.core.deps.protocolError(
            "Pi did not attach the distinct forked session",
          );
        }
        return child;
      },
      (effect, forkInput) =>
        effect.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapter.ProviderAdapterForkThreadError({
                driver: PI_PROVIDER,
                providerThreadId: forkInput.sourceProviderThread.id,
                cause,
              }),
          ),
        ),
    );
}
