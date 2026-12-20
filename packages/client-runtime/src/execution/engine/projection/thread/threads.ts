import { mFallback } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import type {
  EnvironmentId as EnvironmentIdType,
  ThreadId as ThreadIdType,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { HttpClient } from "effect/http";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../../host/connection/supervisor/registry.ts";
import * as Persistence from "../../../../host/connection/storage/persistence.ts";
import { parseThreadKey, threadKey } from "../../../../protocol/identity/entities.ts";
import { followStreamInEnvironment } from "../../../../transport/rpc/runtime.ts";
import { THREAD_SNAPSHOT_IDLE_TTL_MS } from "../threadRetention.ts";
import * as ThreadSnapshotLoader from "../threadSnapshotHttp.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "../threadState.ts";
import {
  HISTORY_LOAD_ERROR,
  THREAD_SYNC_ERROR,
  WORK_HISTORY_CHANGED_ERROR,
  cachedThreadState,
  type ThreadResumeCache,
} from "./threadStateHelpers.ts";
import type * as ThreadHistoryController from "./threadHistoryController.ts";
import { makeEnvironmentThreadState } from "./threadStateLive.ts";

const THREAD_ERRORS: ReadonlySet<string> = new Set([
  THREAD_SYNC_ERROR,
  HISTORY_LOAD_ERROR,
  WORK_HISTORY_CHANGED_ERROR,
]);

/**
 * A thread or history error in the active language. Errors this module wrote translate;
 * messages from the server or another error stay as they are.
 * @public
 */
export function threadErrorText(error: string, resolve: MFunctionType = mFallback): string {
  return THREAD_ERRORS.has(error) ? resolve(error) : error;
}

export { makeEnvironmentThreadState };
export type { ThreadResumeCache };

function threadStateChanges(
  environmentId: EnvironmentIdType,
  threadId: ThreadIdType,
  resumeCache?: ThreadResumeCache,
) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      makeEnvironmentThreadState(threadId, resumeCache).pipe(Effect.map(SubscriptionRef.changes)),
    ),
  );
}

export function createEnvironmentThreadStateAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    | EnvironmentRegistry.EnvironmentRegistry
    | Persistence.EnvironmentCacheStore
    | ThreadSnapshotLoader.ThreadSnapshotLoader
    | HttpClient.HttpClient
    | ThreadHistoryController.ThreadHistoryController
    | R,
    E
  >,
) {
  // Cache definitions must outlive collectible live-atom definitions. The
  // registry retains these nodes without retaining environment or RPC scopes.
  const resumeFamily = Atom.family((key: string) =>
    Atom.make((): ThreadResumeCache => ({
      snapshot: undefined,
      owner: undefined,
    })).pipe(
      Atom.setIdleTTL(THREAD_SNAPSHOT_IDLE_TTL_MS),
      Atom.withLabel(`environment-thread-resume:${key}`),
    ),
  );
  const family = Atom.family((key: string) => {
    const { environmentId, threadId } = parseThreadKey(key);
    const resumeAtom = resumeFamily(key);
    return runtime
      .atom(
        (get) => {
          get.mount(resumeAtom);
          const resume = get.once(resumeAtom);
          const live = threadStateChanges(environmentId, threadId, resume);
          return resume.snapshot === undefined
            ? live
            : Stream.concat(Stream.succeed(cachedThreadState(resume.snapshot.state)), live);
        },
        {
          initialValue: EMPTY_ENVIRONMENT_THREAD_STATE,
        },
      )
      .pipe(Atom.setIdleTTL(0), Atom.withLabel(`environment-thread-state:${key}`));
  });

  return {
    stateAtom: (environmentId: EnvironmentIdType, threadId: ThreadIdType) =>
      family(threadKey({ environmentId, threadId })),
  };
}

export * from "../../runtime/checkpointDiff.ts";
export * as BoundedThreadSnapshotLoader from "./boundedThreadSnapshotHttp.ts";
export * as ThreadHistoryController from "./threadHistoryController.ts";
export type { ThreadHistoryLoadEarlierResult } from "./threadHistoryController.ts";
export * from "./threadHistoryMerge.ts";
export * from "../threadSnapshotHttp.ts";
export * from "../../runtime/threadDetail.ts";
export * from "../threadState.ts";
