import type {
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  ProviderThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import * as Pool from "../idleSessionPool.ts";
import { cancelIdleFiber, sessionKey } from "../IdleCompactionSession.ts";
import { writeProviderSessionEvents } from "../sessionReleaseReconciliation.ts";
import { busyTurnKey, withoutMapKey } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionMcpCredentials } from "./sessionMcpCredentials.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";
import type { makeProviderSessionRelease } from "./providerSessionRelease.ts";
import type { makeIdleThreadUnload } from "./idleThreadUnload.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";
import type { PreparedMcpCredential } from "./providerSessionTypes.ts";

export const makeProviderThreadAttachment = ({
  readLinkedEnvironments,
  sessions,
  threadAttachment,
  threadAttachmentKey,
  nextIdleSeq,
  clearSkippedCompaction,
  updateSessionEntry,
  dropMcpCredentialReservation,
  prepareMcpSession,
  recordServices,
  revokeUnusedMcpCredential,
  scheduleThreadUnload,
  reclaimIdleSessions,
  withActivityError,
  scheduleIdleReleaseInternal,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  | "readLinkedEnvironments"
  | "sessions"
  | "threadAttachment"
  | "threadAttachmentKey"
  | "nextIdleSeq"
  | "clearSkippedCompaction"
  | "updateSessionEntry"
> &
  Pick<
    Effect.Success<ReturnType<typeof makeSessionMcpCredentials>>,
    "dropMcpCredentialReservation" | "prepareMcpSession"
  > &
  Pick<ReturnType<typeof makeSessionSubscribers>, "recordServices"> &
  Pick<ReturnType<typeof makeProviderSessionRelease>, "revokeUnusedMcpCredential"> &
  Pick<ReturnType<typeof makeIdleThreadUnload>, "scheduleThreadUnload"> &
  Pick<
    Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>,
    "reclaimIdleSessions" | "withActivityError" | "scheduleIdleReleaseInternal"
  >) => {
  const attachThread = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
  }) =>
    withActivityError(
      input.providerSessionId,
      Ref.modify(sessions, (current) => {
        const key = sessionKey(input.providerSessionId);
        const entry = current.get(key);
        if (entry === undefined || entry.attachedThreadIds.has(input.threadId)) {
          return [undefined, current] as const;
        }
        return [
          entry.runtime,
          new Map(current).set(key, {
            ...entry,
            attachedThreadIds: new Set([...entry.attachedThreadIds, input.threadId]),
          }),
        ] as const;
      }),
    );

  const removeThreadAttachment = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  }) =>
    updateSessionEntry(input.providerSessionId, (entry) =>
      entry.runtime !== input.runtime || !entry.attachedThreadIds.has(input.threadId)
        ? entry
        : Pool.detachThreadEntryState(entry, input.threadId).entry,
    );

  const isProviderThreadLoaded = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThreadKey: string;
  }) =>
    Ref.get(sessions).pipe(
      Effect.map(
        (current) =>
          current
            .get(sessionKey(input.providerSessionId))
            ?.loadedProviderThreadKeyByThread.get(input.threadId) === input.providerThreadKey,
      ),
    );

  const forgetProviderThreadLoaded = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  }) =>
    updateSessionEntry(input.providerSessionId, (entry) =>
      entry.runtime !== input.runtime || !entry.loadedProviderThreadKeyByThread.has(input.threadId)
        ? entry
        : {
            ...entry,
            loadedProviderThreadKeyByThread: withoutMapKey(
              entry.loadedProviderThreadKeyByThread,
              input.threadId,
            ),
          },
    );

  /** Pass the setting read before a native load; cache hits keep the earlier record. */
  const markProviderThreadLoaded = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThreadKey: string;
    readonly linkedEnvironments: boolean | null | undefined;
  }) =>
    updateSessionEntry(input.providerSessionId, (entry) => {
      const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
      loadedProviderThreadKeyByThread.set(input.threadId, input.providerThreadKey);
      const linkedEnvironmentsByThread = new Map(entry.linkedEnvironmentsByThread);
      if (
        input.linkedEnvironments !== undefined &&
        !linkedEnvironmentsByThread.has(input.threadId)
      ) {
        linkedEnvironmentsByThread.set(input.threadId, input.linkedEnvironments);
      }
      return { ...entry, loadedProviderThreadKeyByThread, linkedEnvironmentsByThread };
    });

  const loadNatively = <A, E>(load: Effect.Effect<A, E>) =>
    readLinkedEnvironments.pipe(
      Effect.flatMap((linkedEnvironments) =>
        load.pipe(Effect.map((loaded) => ({ loaded, linkedEnvironments }))),
      ),
    );

  const makeMcpReservationDropper = (threadId: ThreadId, getId: () => string | undefined) => {
    let dropped = false;
    return () => {
      const mcpCredentialId = getId();
      if (dropped || mcpCredentialId === undefined) return;
      dropped = true;
      dropMcpCredentialReservation(threadId, mcpCredentialId);
    };
  };

  const ensureThreadAttached = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerInstanceId: ProviderInstanceId;
  }) =>
    Effect.suspend(() => {
      let attachedTo: ProviderAdapter.ProviderAdapterV2SessionRuntime | undefined;
      let preparedForCleanup: PreparedMcpCredential | undefined;
      const dropReservation = makeMcpReservationDropper(
        input.threadId,
        () => preparedForCleanup?.mcpCredentialId,
      );
      // Lock attach through rollback so concurrent attaches cannot observe an attachment about to be undone.
      const attach = Effect.gen(function* () {
        const attached = yield* attachThread(input).pipe(
          // Record without interruption so cleanup undoes only this call's attachment.
          Effect.tap((runtime) => Effect.sync(() => (attachedTo = runtime))),
          Effect.uninterruptible,
        );
        if (attached !== undefined) {
          const prepared = yield* prepareMcpSession(input.threadId, input.providerInstanceId);
          preparedForCleanup = prepared;
          if (prepared.mcpCredentialId !== undefined) {
            const mcpCredentialId = prepared.mcpCredentialId;
            yield* updateSessionEntry(input.providerSessionId, (entry) => ({
              ...entry,
              mcpCredentialIdByThread: new Map(entry.mcpCredentialIdByThread).set(
                input.threadId,
                mcpCredentialId,
              ),
            }));
          }
          const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
          if (entry !== undefined) {
            yield* withActivityError(
              input.providerSessionId,
              writeProviderSessionEvents(recordServices, {
                runtime: entry.runtime,
                threadIds: [input.threadId],
                type: "provider-session.attached",
                payload: entry.runtime.providerSession,
              }),
            );
          }
        }
      }).pipe(
        Effect.onError(() => {
          if (attachedTo === undefined) return Effect.void;
          const excludeRuntime = attachedTo;
          return removeThreadAttachment({ ...input, runtime: excludeRuntime }).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                dropReservation();
                // Other live processes hold reused MCP credentials; revocation would break their clients.
                if (preparedForCleanup?.issued !== true) return Effect.void;
                return revokeUnusedMcpCredential({
                  threadId: input.threadId,
                  mcpCredentialId: preparedForCleanup.mcpCredentialId,
                  excludeRuntime,
                });
              }),
            ),
          );
        }),
      );
      return threadAttachment
        .withLock(threadAttachmentKey(input), attach)
        .pipe(Effect.ensuring(Effect.sync(dropReservation)));
    });

  // Marks only the entry this runtime belongs to: a released or replaced session must not
  // gain a busy turn that never ends. Succeeds with whether the turn was marked.
  const markBusy = (
    providerSessionId: ProviderSessionId,
    turnKey: string,
    runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
    threadId?: ThreadId,
    idleClass?: Pool.SessionIdleClass,
  ) =>
    withActivityError(
      providerSessionId,
      Effect.gen(function* () {
        const key = sessionKey(providerSessionId);
        const marked = yield* Ref.modify(sessions, (current) => {
          const entry = current.get(key);
          if (entry === undefined || entry.runtime !== runtime)
            return [undefined, current] as const;
          return [
            { idleFiber: entry.idleFiber },
            new Map(current).set(key, {
              ...Pool.markEntryBusyState(entry, threadId, idleClass),
              busyTurns: new Set(entry.busyTurns).add(turnKey),
              idleFiber: null,
              pinnedSinceMs: null,
            }),
          ] as const;
        });
        if (marked === undefined) return false;
        if (threadId !== undefined) yield* clearSkippedCompaction([threadId]);
        yield* cancelIdleFiber(marked.idleFiber);
        return true;
      }),
    );

  const markIdle = (
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    runOrdinal: number,
  ) =>
    withActivityError(
      providerSessionId,
      Effect.gen(function* () {
        const key = sessionKey(providerSessionId);
        const nowMs = yield* Clock.currentTimeMillis;
        const seq = nextIdleSeq();
        const becameIdle = yield* Ref.modify(sessions, (current) => {
          const entry = current.get(key);
          if (entry === undefined) return [false, current] as const;
          const busyTurns = new Set(entry.busyTurns);
          busyTurns.delete(busyTurnKey(providerThreadId, runOrdinal));
          const next = busyTurns.size === 0 ? Pool.markEntryIdleState(entry, nowMs, seq) : entry;
          return [busyTurns.size === 0, new Map(current).set(key, { ...next, busyTurns })] as const;
        });
        yield* scheduleIdleReleaseInternal(providerSessionId);
        yield* scheduleThreadUnload(providerSessionId, providerThreadId);
        if (becameIdle) {
          yield* reclaimIdleSessions({ preserveProviderSessionId: providerSessionId });
        }
      }),
    );

  return {
    isProviderThreadLoaded,
    forgetProviderThreadLoaded,
    markProviderThreadLoaded,
    loadNatively,
    makeMcpReservationDropper,
    ensureThreadAttached,
    markBusy,
    markIdle,
  };
};
