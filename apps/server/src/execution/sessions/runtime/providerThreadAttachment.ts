import type {
  ProviderSessionId,
  ThreadId,
  ProviderThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { ProviderAdapterV2SessionRuntime } from "../../policy/runtime/providerRuntimeTypes.ts";
import * as Pool from "../idleSessionPool.ts";
import { cancelIdleFiber, sessionKey } from "../IdleCompactionSession.ts";
import { busyTurnKey } from "./providerSessionTypes.ts";
import type { captureProviderSessionState } from "./providerSessionState.ts";
import type { makeProviderSessionReclamation } from "./providerSessionReclamation.ts";

type AttachmentDeps = Pick<
  Effect.Success<ReturnType<typeof captureProviderSessionState>>,
  "sessions" | "nextIdleSeq" | "clearSkippedCompaction" | "updateSessionEntry"
> &
  Pick<
    Effect.Success<ReturnType<typeof makeProviderSessionReclamation>>,
    "reclaimIdleSessions" | "withActivityError" | "scheduleIdleReleaseInternal"
  >;

const isProviderThreadLoadedIn = (
  sessions: AttachmentDeps["sessions"],
  input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThreadKey: string;
    readonly runtime: ProviderAdapterV2SessionRuntime;
  },
) =>
  Ref.get(sessions).pipe(
    Effect.map((current) => {
      const entry = current.get(sessionKey(input.providerSessionId));
      return (
        entry?.runtime === input.runtime &&
        entry.threadId === input.threadId &&
        entry.loadedProviderThreadKey === input.providerThreadKey
      );
    }),
  );

// Marks only the entry this runtime belongs to: a released or replaced session must not
// gain a busy turn that never ends. Succeeds with whether the turn was marked.
const markSessionBusy = (
  deps: AttachmentDeps,
  providerSessionId: ProviderSessionId,
  turnKey: string,
  runtime: ProviderAdapterV2SessionRuntime,
  threadId?: ThreadId,
  idleClass?: Pool.SessionIdleClass,
) =>
  deps.withActivityError(
    providerSessionId,
    Effect.gen(function* () {
      const key = sessionKey(providerSessionId);
      const marked = yield* Ref.modify(deps.sessions, (current) => {
        const entry = current.get(key);
        if (entry === undefined || entry.runtime !== runtime) return [undefined, current] as const;
        return [
          { idleFiber: entry.idleFiber },
          new Map(current).set(key, {
            ...Pool.markEntryBusyState(entry, idleClass),
            busyTurns: new Set(entry.busyTurns).add(turnKey),
            idleFiber: null,
          }),
        ] as const;
      });
      if (marked === undefined) return false;
      if (threadId !== undefined) yield* deps.clearSkippedCompaction([threadId]);
      yield* cancelIdleFiber(marked.idleFiber);
      return true;
    }),
  );

const markSessionIdle = (
  deps: AttachmentDeps,
  providerSessionId: ProviderSessionId,
  providerThreadId: ProviderThreadId,
  runOrdinal: number,
  runtime: ProviderAdapterV2SessionRuntime,
) =>
  deps.withActivityError(
    providerSessionId,
    Effect.gen(function* () {
      const key = sessionKey(providerSessionId);
      const nowMs = yield* Clock.currentTimeMillis;
      const seq = deps.nextIdleSeq();
      const becameIdle = yield* Ref.modify(deps.sessions, (current) => {
        const entry = current.get(key);
        if (
          entry === undefined ||
          entry.runtime !== runtime ||
          !entry.busyTurns.has(busyTurnKey(providerThreadId, runOrdinal))
        )
          return [false, current] as const;
        const busyTurns = new Set(entry.busyTurns);
        busyTurns.delete(busyTurnKey(providerThreadId, runOrdinal));
        const next = busyTurns.size === 0 ? Pool.markEntryIdleState(entry, nowMs, seq) : entry;
        return [busyTurns.size === 0, new Map(current).set(key, { ...next, busyTurns })] as const;
      });
      if (becameIdle) {
        yield* deps.scheduleIdleReleaseInternal(providerSessionId, runtime);
        yield* deps.reclaimIdleSessions({ preserveProviderSessionId: providerSessionId });
      }
    }),
  );

export const makeProviderThreadAttachment = (deps: AttachmentDeps) => {
  const isProviderThreadLoaded = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThreadKey: string;
    readonly runtime: ProviderAdapterV2SessionRuntime;
  }) => isProviderThreadLoadedIn(deps.sessions, input);

  const forgetProviderThreadLoaded = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly runtime: ProviderAdapterV2SessionRuntime;
  }) =>
    deps.updateSessionEntry(input.providerSessionId, (entry) =>
      entry.runtime !== input.runtime || entry.threadId !== input.threadId
        ? entry
        : { ...entry, loadedProviderThreadKey: undefined },
    );

  const markProviderThreadLoaded = (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly runtime: ProviderAdapterV2SessionRuntime;
    readonly providerThreadKey: string;
  }) =>
    deps.updateSessionEntry(input.providerSessionId, (entry) =>
      entry.runtime !== input.runtime || entry.threadId !== input.threadId
        ? entry
        : { ...entry, loadedProviderThreadKey: input.providerThreadKey },
    );

  const markBusy = (
    providerSessionId: ProviderSessionId,
    turnKey: string,
    runtime: ProviderAdapterV2SessionRuntime,
    threadId?: ThreadId,
    idleClass?: Pool.SessionIdleClass,
  ) => markSessionBusy(deps, providerSessionId, turnKey, runtime, threadId, idleClass);

  const markIdle = (
    providerSessionId: ProviderSessionId,
    providerThreadId: ProviderThreadId,
    runOrdinal: number,
    runtime: ProviderAdapterV2SessionRuntime,
  ) => markSessionIdle(deps, providerSessionId, providerThreadId, runOrdinal, runtime);

  return {
    isProviderThreadLoaded,
    forgetProviderThreadLoaded,
    markProviderThreadLoaded,
    markBusy,
    markIdle,
  };
};
