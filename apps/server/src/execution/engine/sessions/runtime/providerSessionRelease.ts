import type { ProviderSessionId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import { providerSessionsTotal, withMetrics } from "../../../../platform/observability/Metrics.ts";
import type { ProviderAdapterV2Error } from "../../policy/runtime/providerRuntimeErrors.ts";
import type { ProviderAdapterV2SessionRuntime } from "../../policy/runtime/providerRuntimeTypes.ts";
import * as Pool from "../idleSessionPool.ts";
import { cancelIdleFiber, sessionKey } from "../IdleCompactionSession.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import {
  type ProviderSessionReleaseReason,
  readReleasedProviderThreads,
  writeReleasedToolCallEvents,
  writeReleasedSubagentEvents,
  writeReleaseRecords,
} from "../sessionReleaseReconciliation.ts";
import {
  RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
  type OwnBusyTurns,
  isOwnBusyTurn,
  mapReleaseError,
} from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeSessionMcpCredentials } from "./sessionMcpCredentials.ts";
import type { makeSessionSubscribers } from "./sessionSubscribers.ts";

export const makeProviderSessionRelease = ({
  sessions,
  releaseRecordRetries,
  sessionOpen,
  isMcpCredentialReserved,
  clearMcpSession,
  failSubscribers,
  interruptSubscribers,
  endSubscribers,
  recordServices,
}: Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "sessions" | "releaseRecordRetries" | "sessionOpen"
> &
  Pick<
    Effect.Success<ReturnType<typeof makeSessionMcpCredentials>>,
    "isMcpCredentialReserved" | "clearMcpSession"
  > &
  Pick<
    ReturnType<typeof makeSessionSubscribers>,
    "failSubscribers" | "interruptSubscribers" | "endSubscribers" | "recordServices"
  >) => {
  const retryReleaseRecords = (
    input: Omit<Parameters<typeof writeReleaseRecords>[1], "replaced">,
  ) => {
    const providerSessionId = input.entry.runtime.providerSessionId;
    const attempt = Effect.gen(function* () {
      const exit = yield* Effect.exit(
        sessionOpen.withLock(
          providerSessionId,
          Effect.gen(function* () {
            const replaced = (yield* Ref.get(sessions)).has(sessionKey(providerSessionId));
            yield* writeReleaseRecords(recordServices, { ...input, replaced });
          }),
        ),
      );
      if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
      yield* Effect.logWarning("orchestration-v2.provider-session-release-records-failed", {
        providerSessionId,
        cause: exit.cause,
      });
      // SQL commit failures are defects; retry every cause except interruption.
      return yield* Effect.fail(exit.cause);
    });
    return attempt.pipe(
      Effect.retry({
        schedule: Schedule.exponential("1 second").pipe(
          Schedule.modifyDelay(({ duration }) =>
            Effect.succeed(Duration.min(duration, Duration.seconds(30))),
          ),
        ),
      }),
      Effect.delay("1 second"),
      FiberSet.run(releaseRecordRetries),
    );
  };

  const logReleaseFailure =
    (providerSessionId: ProviderSessionId) =>
    <E, R>(release: Effect.Effect<void, E, R>) =>
      release.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.provider-session-release-failed", {
            providerSessionId,
            cause,
          }),
        ),
      );

  // A request the event pump is persisting for this runtime lands before
  // the cutoff, and once the entry is gone the pump persists no more for
  // it.
  const removeLiveEntry = Effect.fn("ProviderSessionManager.removeLiveEntry")(function* (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly onlyIfIdle?: boolean;
    readonly onlyIfIdleGeneration?: number;
    readonly keepIfBusyOtherThan?: OwnBusyTurns;
    readonly keepIf?: Effect.Effect<boolean>;
  }): Effect.fn.Return<readonly [Option.Option<LiveSessionEntry>, DateTime.Utc]> {
    const key = sessionKey(input.providerSessionId);
    const candidate = (yield* Ref.get(sessions)).get(key);
    if (candidate === undefined) {
      return [Option.none<LiveSessionEntry>(), yield* DateTime.now] as const;
    }
    const remove = (keepRequested: boolean) =>
      Effect.zip(
        Ref.modify(sessions, (current) => {
          const existing = current.get(key);
          if (existing !== candidate) {
            return [existing === undefined ? "gone" : "changed", current] as const;
          }
          if (
            ((input.onlyIfIdle === true || input.onlyIfIdleGeneration !== undefined) &&
              !Pool.isEntryIdleEvictable(existing)) ||
            (input.onlyIfIdleGeneration !== undefined &&
              existing.idleGeneration !== input.onlyIfIdleGeneration)
          ) {
            return ["kept", current] as const;
          }
          const own = input.keepIfBusyOtherThan;
          if (
            keepRequested ||
            (own !== undefined &&
              [...existing.busyTurns].some((turnKey) => !isOwnBusyTurn(turnKey, own)))
          ) {
            if (own === undefined) return ["kept", current] as const;
            // The caller settled its own turns; one whose end never arrives must not keep
            // the session from going idle once the turn it was kept for ends.
            const busyTurns = new Set(
              [...existing.busyTurns].filter((turnKey) => !isOwnBusyTurn(turnKey, own)),
            );
            return ["kept", new Map(current).set(key, { ...existing, busyTurns })] as const;
          }
          const updated = new Map(current);
          updated.delete(key);
          return ["removed", updated] as const;
        }),
        DateTime.now,
      );
    const [outcome, releasedAt] = yield* (input.keepIf ?? Effect.succeed(false)).pipe(
      Effect.flatMap(remove),
      candidate.requestEventPermit.withPermits(1),
    );
    if (outcome === "changed") return yield* removeLiveEntry(input);
    return [
      outcome === "removed" ? Option.some(candidate) : Option.none<LiveSessionEntry>(),
      releasedAt,
    ] as const;
  });

  // Scope close can wedge on a misbehaving adapter finalizer (e.g. a
  // provider process that never yields its message stream).
  const closeScopeWithin = Effect.fn("ProviderSessionManager.closeScopeWithin")(function* (
    scope: Scope.Closeable,
    annotations: { readonly providerSessionId?: ProviderSessionId; readonly reason: string },
  ) {
    const closeFiber = yield* Scope.close(scope, Exit.void).pipe(
      Effect.exit,
      Effect.forkDetach({ startImmediately: true }),
    );
    const closeExit = yield* Fiber.join(closeFiber).pipe(
      Effect.timeoutOption(RELEASE_SCOPE_CLOSE_TIMEOUT_MS),
    );
    if (Option.isNone(closeExit)) {
      yield* Effect.logWarning("orchestration-v2.provider-session-scope-close-timeout", {
        ...annotations,
        timeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
      });
      yield* Fiber.join(closeFiber).pipe(
        Effect.flatMap((exit) =>
          Exit.isFailure(exit)
            ? Effect.logWarning("orchestration-v2.provider-session-scope-close-failed", {
                ...annotations,
                cause: exit.cause,
              })
            : Effect.logInfo(
                "orchestration-v2.provider-session-scope-close-completed-late",
                annotations,
              ),
        ),
        Effect.forkDetach,
      );
    }
    return closeExit;
  });

  const revokeUnusedMcpCredential = (input: {
    readonly threadId: ThreadId;
    readonly mcpCredentialId: string | undefined;
    readonly excludeRuntime: ProviderAdapterV2SessionRuntime;
  }) =>
    Ref.get(sessions).pipe(
      Effect.flatMap((current) => {
        const { mcpCredentialId } = input;
        const heldElsewhere =
          (mcpCredentialId !== undefined &&
            isMcpCredentialReserved(input.threadId, mcpCredentialId)) ||
          Array.from(current.values()).some(
            (other) =>
              other.runtime !== input.excludeRuntime &&
              (other.attachedThreadIds.has(input.threadId) ||
                (mcpCredentialId !== undefined &&
                  other.mcpCredentialIdByThread.get(input.threadId) === mcpCredentialId)),
          );
        return heldElsewhere ? Effect.void : clearMcpSession(input.threadId, mcpCredentialId);
      }),
    );

  const releaseEntry = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
    readonly detachedThreadId?: ThreadId;
    readonly cancelIdleFiber?: boolean;
    readonly onlyIfIdle?: boolean;
    readonly onlyIfIdleGeneration?: number;
    readonly keepIfBusyOtherThan?: OwnBusyTurns;
    readonly keepIf?: Effect.Effect<boolean>;
    readonly gracefulSubscribers?: boolean;
    readonly eventStreamCause?: Cause.Cause<ProviderAdapterV2Error>;
  }) =>
    Effect.acquireUseRelease(
      removeLiveEntry(input),
      ([entry, releasedAt]) =>
        Option.match(entry, {
          onNone: () => Effect.void,
          onSome: (entry) =>
            Effect.gen(function* () {
              const detachedThread =
                input.detachedThreadId === undefined
                  ? {}
                  : { detachedThreadId: input.detachedThreadId };
              const releasedProviderThreads = yield* readReleasedProviderThreads(recordServices, {
                entry,
                reason: input.reason,
                ...detachedThread,
              });
              if (input.cancelIdleFiber !== false) {
                yield* cancelIdleFiber(entry.idleFiber);
              }
              // Queued events can persist tool calls after the release-time scan.
              const afterDrain = Effect.forEach(
                releasedProviderThreads,
                (thread) =>
                  writeReleasedToolCallEvents(recordServices, thread, releasedAt).pipe(
                    Effect.andThen(writeReleasedSubagentEvents(recordServices, thread, releasedAt)),
                  ),
                { discard: true },
              ).pipe(logReleaseFailure(input.providerSessionId));
              if (input.gracefulSubscribers === true) {
                yield* endSubscribers(entry, afterDrain);
              } else if (input.reason === "server_shutdown") {
                yield* interruptSubscribers(entry);
              } else {
                yield* failSubscribers(
                  entry,
                  input.detail ?? `Provider session released: ${input.reason}.`,
                  afterDrain,
                  input.eventStreamCause,
                  input.detachedThreadId,
                );
              }
              const closeExit = yield* closeScopeWithin(entry.scope, {
                providerSessionId: input.providerSessionId,
                reason: input.reason,
              });
              const records = {
                entry,
                reason: input.reason,
                ...(input.detail === undefined ? {} : { detail: input.detail }),
                releasedProviderThreads,
                releasedAt,
                ...detachedThread,
              };
              const recorded = yield* Effect.exit(
                writeReleaseRecords(recordServices, { ...records, replaced: false }),
              );
              if (Exit.isFailure(recorded)) {
                yield* retryReleaseRecords(records);
                return yield* recorded;
              }
              if (Option.isSome(closeExit) && Exit.isFailure(closeExit.value)) {
                return yield* Effect.failCause(closeExit.value.cause);
              }
            }).pipe(
              withMetrics({
                counter: providerSessionsTotal,
                attributes: {
                  provider: entry.runtime.driver,
                  operation: "release",
                  reason: input.reason,
                },
              }),
            ),
        }),
      ([entry]) =>
        Option.match(entry, {
          onNone: () => Effect.void,
          onSome: (entry) =>
            // Revoke recorded credentials after process death, except those held by live replacements.
            Effect.forEach(
              entry.mcpCredentialIdByThread,
              ([threadId, mcpCredentialId]) =>
                revokeUnusedMcpCredential({
                  threadId,
                  mcpCredentialId,
                  excludeRuntime: entry.runtime,
                }),
              { discard: true },
            ),
        }),
    ).pipe(mapReleaseError(input.providerSessionId, input.reason));

  return { logReleaseFailure, closeScopeWithin, revokeUnusedMcpCredential, releaseEntry };
};
