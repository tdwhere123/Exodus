import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentThreadDetailAtoms,
  createEnvironmentThreadStateAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  presentThreadShell,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@exodus/client-runtime/host/connection";
import {
  arrayElementsEqual,
  parseProjectRefCollectionKey,
  parseThreadKey,
  projectRefCollectionKey,
  threadKey,
} from "@exodus/client-runtime/protocol/identity";
import {
  OrchestrationV2ThreadShell,
  type OrchestrationV2ShellSnapshot,
} from "@exodus/contracts/execution";
import type { ScopedProjectRef } from "@exodus/contracts/host";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSnapshotAtom } from "./shell";

const EMPTY_THREADS: ReadonlyArray<OrchestrationV2ThreadShell> = Object.freeze([]);
const EMPTY_THREAD_SHELLS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);

const sameWireThreadShell = Schema.toEquivalence(OrchestrationV2ThreadShell);
const scopedThreads = new WeakMap<
  OrchestrationV2ThreadShell,
  Map<EnvironmentId, EnvironmentThreadShell>
>();

function scopedThread(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
): EnvironmentThreadShell {
  let byEnvironment = scopedThreads.get(thread);
  if (byEnvironment === undefined) {
    byEnvironment = new Map();
    scopedThreads.set(thread, byEnvironment);
  }
  let presented = byEnvironment.get(environmentId);
  if (presented === undefined) {
    presented = presentThreadShell(environmentId, thread);
    byEnvironment.set(environmentId, presented);
  }
  return presented;
}

// During active runs, hold streaming tick bumps (timestamps, positive counts, latest message)
// so coarse shell consumers avoid redundant updates; once idle, all fields count again.
function sameApartFromStreaming(
  previous: EnvironmentThreadShell,
  next: EnvironmentThreadShell,
): boolean {
  if (previous === next) {
    return true;
  }
  if (previous.environmentId !== next.environmentId || !threadRuntimeIsActive(next.runtime)) {
    return false;
  }
  const before = previous.source;
  const after = next.source;
  return (
    before.itemCount > 0 === after.itemCount > 0 &&
    before.visibleItemCount > 0 === after.visibleItemCount > 0 &&
    sameWireThreadShell(
      {
        ...before,
        updatedAt: after.updatedAt,
        itemCount: after.itemCount,
        visibleItemCount: after.visibleItemCount,
        latestVisibleMessage: after.latestVisibleMessage,
      },
      after,
    )
  );
}

const isRunning = (status: string) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

/** Projects canonical shell snapshots into EnvironmentThreadShell lists. */
export function createThreadShellAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
}) {
  const environmentThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlyArray<OrchestrationV2ThreadShell> =>
        get(input.snapshotAtom(environmentId))?.threads ?? EMPTY_THREADS,
    ).pipe(Atom.withLabel(`web-environment-threads:${environmentId}`)),
  );

  const activeThreadIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<ThreadId> => {
      const previous = Option.getOrElse(
        get.self<ReadonlyArray<ThreadId>>(),
        (): ReadonlyArray<ThreadId> => [],
      );
      const next: ThreadId[] = [];
      for (const shell of get(environmentThreadsAtom(environmentId))) {
        const activityRunning =
          shell.activityRunStatus !== undefined &&
          shell.activityRunStatus !== null &&
          isRunning(shell.activityRunStatus);
        if (isRunning(shell.status) || activityRunning || shell.activeRunId !== null) {
          next.push(shell.id);
        }
      }
      return arrayElementsEqual(previous, next) ? previous : next;
    }).pipe(Atom.withLabel(`web-active-thread-ids:${environmentId}`)),
  );

  const threadShellsAtom = Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
    const previous = Option.getOrElse(
      get.self<ReadonlyArray<EnvironmentThreadShell>>(),
      () => EMPTY_THREAD_SHELLS,
    );
    const next: EnvironmentThreadShell[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        next.push(scopedThread(environmentId, thread));
      }
    }
    return arrayElementsEqual(previous, next) ? previous : next;
  }).pipe(Atom.withLabel("web-thread-shell-list"));

  const quietThreadShellsAtom = Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
    const previous = Option.getOrElse(
      get.self<ReadonlyArray<EnvironmentThreadShell>>(),
      () => EMPTY_THREAD_SHELLS,
    );
    const previousByKey = new Map(
      previous.map((thread) => [
        threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
        thread,
      ]),
    );
    const next: EnvironmentThreadShell[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        const candidate = scopedThread(environmentId, thread);
        const prior = previousByKey.get(threadKey({ environmentId, threadId: thread.id }));
        next.push(
          prior !== undefined && sameApartFromStreaming(prior, candidate) ? prior : candidate,
        );
      }
    }
    return arrayElementsEqual(previous, next) ? previous : next;
  }).pipe(Atom.withLabel("web-quiet-thread-shell-list"));

  const threadShellsForProjectRefsAtomFamily = Atom.family((key: string) => {
    const projectRefs = parseProjectRefCollectionKey(key);
    return Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
      const previous = Option.getOrElse(
        get.self<ReadonlyArray<EnvironmentThreadShell>>(),
        () => EMPTY_THREAD_SHELLS,
      );
      const next: EnvironmentThreadShell[] = [];
      const seen = new Set<string>();
      for (const projectRef of projectRefs) {
        for (const thread of get(environmentThreadsAtom(projectRef.environmentId))) {
          if (thread.projectId !== projectRef.projectId) continue;
          const id = threadKey({ environmentId: projectRef.environmentId, threadId: thread.id });
          if (seen.has(id)) continue;
          seen.add(id);
          next.push(scopedThread(projectRef.environmentId, thread));
        }
      }
      return arrayElementsEqual(previous, next) ? previous : next;
    }).pipe(Atom.withLabel(`web-thread-shells-for-projects:${key}`));
  });

  return {
    environmentThreadsAtom,
    activeThreadIdsAtom,
    threadShellsAtom,
    quietThreadShellsAtom,
    threadShellsForProjectRefsAtom: (refs: ReadonlyArray<ScopedProjectRef>) =>
      threadShellsForProjectRefsAtomFamily(projectRefCollectionKey(refs)),
  };
}

const canonicalThreadShells = createThreadShellAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  snapshotAtom: environmentSnapshotAtom,
});

export const { threadShellsAtom, quietThreadShellsAtom, threadShellsForProjectRefsAtom } =
  canonicalThreadShells;

const environmentThreads = createEnvironmentThreadStateAtoms(connectionAtomRuntime);
export const environmentThreadDetails = {
  ...createEnvironmentThreadDetailAtoms(environmentThreads.stateAtom),
  threadsAtom: canonicalThreadShells.environmentThreadsAtom,
  activeThreadIdsAtom: canonicalThreadShells.activeThreadIdsAtom,
};

const EMPTY_THREAD_STATE_ATOM = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE)).pipe(
  Atom.withLabel("web-environment-thread:empty"),
);

function sameOptionString(left: Option.Option<string>, right: Option.Option<string>): boolean {
  return Option.isNone(left)
    ? Option.isNone(right)
    : Option.isSome(right) && left.value === right.value;
}

const quietStructureByResult = new WeakMap<
  AsyncResult.AsyncResult<EnvironmentThreadState>,
  unknown
>();

// Holds previous EnvironmentThreadState while only streamed assistant/reasoning text advances;
// structural, history, status, and error changes pass through immediately.
const quietThreadStateAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get): AsyncResult.AsyncResult<EnvironmentThreadState> => {
    const raw = AsyncResult.getOrElse(
      get(environmentThreads.stateAtom(ref.environmentId, ref.threadId)),
      () => EMPTY_ENVIRONMENT_THREAD_STATE,
    );
    const nextStructure = get(environmentThreadDetails.quietThreadAtom(ref))?.projection ?? null;
    const previousOption = get.self<AsyncResult.AsyncResult<EnvironmentThreadState>>();
    if (Option.isSome(previousOption) && AsyncResult.isSuccess(previousOption.value)) {
      const previousResult = previousOption.value;
      const previousState = previousResult.value;
      if (
        quietStructureByResult.has(previousResult) &&
        quietStructureByResult.get(previousResult) === nextStructure &&
        previousState.status === raw.status &&
        previousState.history === raw.history &&
        sameOptionString(previousState.error, raw.error) &&
        Option.isSome(previousState.data) === Option.isSome(raw.data)
      ) {
        return previousResult;
      }
    }
    const nextResult = AsyncResult.success(raw);
    quietStructureByResult.set(nextResult, nextStructure);
    return nextResult;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`web-quiet-environment-thread:${key}`));
});

export function useEnvironmentThread(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
  options?: { readonly quiet?: boolean },
): EnvironmentThreadState {
  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? options?.quiet === true
        ? quietThreadStateAtomFamily(threadKey({ environmentId, threadId }))
        : environmentThreads.stateAtom(environmentId, threadId)
      : EMPTY_THREAD_STATE_ATOM,
  );
  return AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
}

// Subscribe in one hook to the *selected* Room member bindings (never every Room member).
const quietThreadSet = Atom.family((key: string) => {
  const [environmentId, threadIds] = JSON.parse(key) as [EnvironmentId | null, ThreadId[]];
  return Atom.make((get): ReadonlyMap<ThreadId, EnvironmentThreadState> => {
    const states = new Map<ThreadId, EnvironmentThreadState>();
    if (environmentId !== null) {
      for (const threadId of threadIds) {
        states.set(
          threadId,
          AsyncResult.getOrElse(
            get(quietThreadStateAtomFamily(threadKey({ environmentId, threadId }))),
            () => EMPTY_ENVIRONMENT_THREAD_STATE,
          ),
        );
      }
    }
    return states;
  }).pipe(Atom.setIdleTTL(0));
});

export function useQuietEnvironmentThreads(
  environmentId: EnvironmentId | null,
  threadIds: readonly ThreadId[],
): ReadonlyMap<ThreadId, EnvironmentThreadState> {
  return useAtomValue(
    quietThreadSet(JSON.stringify([environmentId, [...new Set(threadIds)].sort()])),
  );
}

type KeptThreads = ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;

function isDetailDone<E>(result: AsyncResult.AsyncResult<EnvironmentThreadState, E>): boolean {
  if (!AsyncResult.isSuccess(result)) return true;
  const { status, data, error } = result.value;
  if (status === "deleted" || Option.isSome(error)) return true;
  return (
    status === "live" &&
    !Option.exists(data, (thread) => thread.runs.some((run) => isRunning(run.status)))
  );
}

/** Keeps stopped threads mounted until their independent detail stream is live and also reports stopped. */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status">>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}) {
  const runningThreadIdsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const previous = Option.getOrElse(
        get.self<ReadonlyArray<ThreadId>>(),
        (): ReadonlyArray<ThreadId> => [],
      );
      const running = get(input.threadsAtom(environmentId)).flatMap((thread) =>
        isRunning(thread.status) ? [thread.id] : [],
      );
      return arrayElementsEqual(previous, running) ? previous : running;
    }).pipe(Atom.withLabel(`web-running-thread-ids:${environmentId}`)),
  );

  return Atom.make((get): KeptThreads => {
    const previous = Option.getOrUndefined(get.self<KeptThreads>());
    const kept = new Map<EnvironmentId, ReadonlySet<ThreadId>>();
    for (const environmentId of get(input.environmentIdsAtom)) {
      const threadIds = new Set(get(runningThreadIdsAtom(environmentId)));
      for (const threadId of previous?.get(environmentId) ?? []) {
        if (threadIds.has(threadId)) continue;
        const stateAtom = input.stateAtom(environmentId, threadId);
        // A get dependency would hold stopped streams open until another change rebuilds this atom.
        if (isDetailDone(get.once(stateAtom))) continue;
        threadIds.add(threadId);
        get.subscribe(stateAtom, (state) => {
          if (isDetailDone(state)) get.refreshSelf();
        });
      }
      for (const threadId of threadIds) get.mount(input.stateAtom(environmentId, threadId));
      kept.set(environmentId, threadIds);
    }
    return kept;
  }).pipe(Atom.withLabel("web-running-thread-keep-alive"));
}

export const runningThreadKeepAliveAtom = createRunningThreadKeepAliveAtom({
  environmentIdsAtom: Atom.map(environmentCatalog.catalogValueAtom, (catalog) => [
    ...enabledEnvironmentIds(catalog),
  ]),
  threadsAtom: canonicalThreadShells.environmentThreadsAtom,
  stateAtom: environmentThreads.stateAtom,
});
