import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@exodus/client-runtime/host/connection";
import { presentThreadShell, type EnvironmentThreadShell } from "@exodus/client-runtime/execution";
import { threadKey } from "@exodus/client-runtime/protocol/identity";
import {
  isOlderSettledThreadShell,
  type OrchestrationV2ArchivedShellSnapshot,
  type OrchestrationV2OlderSettledCursor,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2SearchThreadsResult,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import type { ScopedProjectRef, ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

const EMPTY_THREADS: ReadonlyArray<OrchestrationV2ThreadShell> = Object.freeze([]);
const EMPTY_THREAD_SHELLS: ReadonlyArray<EnvironmentThreadShell> = Object.freeze([]);
const EMPTY_THREAD_REFS_BY_PROJECT: ReadonlyMap<
  ProjectId,
  ReadonlyArray<ScopedThreadRef>
> = new Map();

export interface ArchivedSnapshotEntry {
  readonly environmentId: EnvironmentId;
  readonly snapshot: OrchestrationV2ArchivedShellSnapshot;
}

export function makeArchivedThreadsEnvironmentKey(
  environmentIds: ReadonlyArray<EnvironmentId>,
): string {
  return [...environmentIds].sort().join("\u001f");
}

export function createArchivedThreadSnapshotsAtomFamily<E>(_options: {
  readonly getSnapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2ArchivedShellSnapshot, E>>;
  readonly hiddenThreadTagsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<string> | null>;
  readonly hiddenThreadKeysAtom: Atom.Atom<ReadonlySet<string>>;
  readonly liveThreadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  readonly anyEnvironmentHidingAtom: Atom.Atom<boolean>;
  readonly labelPrefix: string;
}) {
  return Atom.family((_environmentKey: string) =>
    Atom.make({
      snapshots: [] as ReadonlyArray<ArchivedSnapshotEntry>,
      error: null as string | null,
      isLoading: false,
    }),
  );
}

export interface OlderSettled {
  readonly before: string;
  readonly beforeMs: number;
  readonly counts: ReadonlyMap<ProjectId, number>;
}

export interface OlderSettledScope {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId> | null;
}

export interface OlderSettledPages {
  readonly threads?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly reads?: ReadonlyArray<unknown>;
  readonly hasMore?: boolean;
  readonly status: "idle" | "pending" | "loading" | "ready" | "failed";
  readonly frontier: OrchestrationV2OlderSettledCursor | null;
  readonly error?: string | null;
}

export interface OlderSettledShelfEnvironment {
  readonly older: OlderSettled | null;
  readonly pages: OlderSettledPages;
}

export function sortOlderSettledScopes(
  scopes: ReadonlyArray<OlderSettledScope>,
): ReadonlyArray<OlderSettledScope> {
  return [...scopes].sort((left, right) => left.environmentId.localeCompare(right.environmentId));
}

export function settledShelfFrontier(
  environments: ReadonlyArray<OlderSettledShelfEnvironment>,
): OrchestrationV2OlderSettledCursor | null {
  let highest: OrchestrationV2OlderSettledCursor | null = null;
  for (const { older, pages } of environments) {
    if (older === null || pages.frontier === null || pages.status === "failed") continue;
    const frontier = pages.frontier;
    if (
      highest === null ||
      frontier.settledAt > highest.settledAt ||
      (frontier.settledAt === highest.settledAt &&
        frontier.threadId !== undefined &&
        (highest.threadId === undefined || frontier.threadId < highest.threadId))
    ) {
      highest = frontier;
    }
  }
  return highest;
}

export function isListedSettledThread(
  thread: Pick<OrchestrationV2ThreadShell, "id" | "settledAt">,
  frontier: OrchestrationV2OlderSettledCursor | null,
): boolean {
  if (frontier === null || thread.settledAt === null) return true;
  const settledAt = DateTime.formatIso(thread.settledAt);
  return !(
    settledAt < frontier.settledAt ||
    (frontier.threadId !== undefined &&
      settledAt === frontier.settledAt &&
      thread.id > frontier.threadId)
  );
}

export function unloadedOlderSettledCount(input: {
  readonly olderSettled: (environmentId: EnvironmentId) => OlderSettled | null;
  readonly scopes: ReadonlyArray<OlderSettledScope>;
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly source: Pick<
      OrchestrationV2ThreadShell,
      "id" | "projectId" | "lineage" | "settledOverride" | "settledAt"
    >;
  }>;
}): number {
  let unloaded = 0;
  for (const scope of input.scopes) {
    const older = input.olderSettled(scope.environmentId);
    if (older === null) continue;
    if (scope.projectIds === null) {
      for (const count of older.counts.values()) unloaded += count;
    } else {
      for (const projectId of scope.projectIds) unloaded += older.counts.get(projectId) ?? 0;
    }
    for (const thread of input.threads) {
      if (
        thread.environmentId === scope.environmentId &&
        (scope.projectIds === null || scope.projectIds.includes(thread.source.projectId)) &&
        isOlderSettledThreadShell(thread.source, older.beforeMs)
      ) {
        unloaded -= 1;
      }
    }
  }
  return Math.max(0, unloaded);
}

export function wantedOlderSettledPages(input: {
  readonly requested: ReadonlyMap<EnvironmentId, number>;
  readonly environments: ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>;
  readonly listedCount: number;
  readonly visibleCount: number;
}): ReadonlyMap<EnvironmentId, number> {
  if (input.listedCount >= input.visibleCount) return input.requested;
  const frontier = settledShelfFrontier([...input.environments.values()]);
  if (frontier === null) return input.requested;
  let next: Map<EnvironmentId, number> | null = null;
  for (const [environmentId, { older, pages }] of input.environments) {
    if (older === null || pages.status !== "ready" || pages.frontier === null) continue;
    if (
      pages.frontier.settledAt !== frontier.settledAt ||
      pages.frontier.threadId !== frontier.threadId
    ) {
      continue;
    }
    next ??= new Map(input.requested);
    next.set(environmentId, (input.requested.get(environmentId) ?? 0) + 1);
  }
  return next ?? input.requested;
}

export type ThreadFamilyRead = "pending" | "failed" | "settled";

export function threadFamilyRead(
  result: AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>,
): ThreadFamilyRead {
  if (AsyncResult.isFailure(result)) return "failed";
  if (result._tag === "Initial" || result.waiting) return "pending";
  return "settled";
}

export function createThreadFamilyAtoms<R, ER, E>(
  _runtime: Atom.AtomRuntime<R, ER>,
  shellStateAtom: (environmentId: EnvironmentId) => Atom.Atom<AsyncResult.AsyncResult<unknown, E>>,
) {
  const emptyFamilyAtom = Atom.make(AsyncResult.initial<OrchestrationV2ThreadFamily, unknown>());
  const emptyRowsAtom = Atom.make<ReadonlyArray<OrchestrationV2ThreadFamily>>([]);
  return {
    snapshotAtom: Atom.family((_environmentId: EnvironmentId) =>
      Atom.make((get) => {
        const result = get(shellStateAtom(_environmentId));
        const state = AsyncResult.isSuccess(result)
          ? (result.value as {
              readonly snapshot?: Option.Option<OrchestrationV2ShellSnapshot>;
            })
          : null;
        return state?.snapshot ? Option.getOrNull(state.snapshot) : null;
      }),
    ),
    familyAtom: (_environmentId: EnvironmentId, _threadId: ThreadId) => emptyFamilyAtom,
    mount: (_registry: unknown, _environmentId: EnvironmentId, _threadId: ThreadId) => () => {},
    mountRows:
      (
        _registry: unknown,
        _environmentId: EnvironmentId,
        _key: string,
        _rows: typeof emptyRowsAtom,
      ) =>
      () => {},
    refresh: (_registry: unknown, _environmentId: EnvironmentId, _threadId: ThreadId) => {},
  };
}

export function createOlderSettledThreadAtoms<R, ER, E>(
  _runtime: Atom.AtomRuntime<R, ER>,
  _shellStateAtom: (environmentId: EnvironmentId) => Atom.Atom<AsyncResult.AsyncResult<unknown, E>>,
) {
  const emptyOlderAtom = Atom.make<OlderSettled | null>(null);
  const emptyShelfAtom = Atom.make<ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>>(
    new Map(),
  );
  const emptyPagesAtom = Atom.make<OlderSettledPages>({
    threads: [],
    hasMore: false,
    status: "idle",
    frontier: null,
    error: null,
  });
  const emptyPageRows = Atom.make<ReadonlyArray<OrchestrationV2ThreadFamily>>([]);
  const emptySearch = Atom.make(AsyncResult.initial<OrchestrationV2SearchThreadsResult, unknown>());
  return {
    olderSettledAtom: (_environmentId: EnvironmentId) => emptyOlderAtom,
    shelfAtom: (
      _scopes: ReadonlyArray<{ readonly scope: OlderSettledScope; readonly pages: number }>,
    ) => emptyShelfAtom,
    retryPages: (_registry: unknown, _scope: OlderSettledScope, _pages: number) => {},
    pagesAtom: (_scope: OlderSettledScope, _pages: number) => emptyPagesAtom,
    pageRowsAtom: (_scope: OlderSettledScope, _pages: number) => emptyPageRows,
    rowsKey: (scope: OlderSettledScope, pages: number) => `${scope.environmentId}:${pages}`,
    searchAtom: (_environmentId: EnvironmentId, _search: OrchestrationV2SearchThreadsInput) =>
      emptySearch,
  };
}

export function createEnvironmentThreadShellAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly snapshotAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<OrchestrationV2ShellSnapshot | null>;
  readonly hiddenThreadTagsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<string> | null>;
}) {
  const environmentThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlyArray<OrchestrationV2ThreadShell> =>
        get(input.snapshotAtom(environmentId))?.threads ?? EMPTY_THREADS,
    ),
  );
  const environmentThreadIndexAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> =>
        new Map(get(environmentThreadsAtom(environmentId)).map((t) => [t.id, t] as const)),
    ),
  );
  const hiddenThreadKeysAtom = Atom.make((): ReadonlySet<string> => new Set());
  const anyEnvironmentHidingAtom = Atom.make((get) =>
    enabledEnvironmentIds(get(input.catalogValueAtom)).some(
      (id) => get(input.hiddenThreadTagsAtom(id)) !== null,
    ),
  );
  const threadShellsAtom = Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
    const out: EnvironmentThreadShell[] = [];
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      for (const thread of get(environmentThreadsAtom(environmentId))) {
        out.push(presentThreadShell(environmentId, thread, null));
      }
    }
    return out;
  });
  const threadShellAtomFamily = Atom.family((key: string) => {
    const [environmentId, threadId] = key.split("\u0000") as [EnvironmentId, ThreadId];
    return Atom.make((get): EnvironmentThreadShell | null => {
      const thread = get(environmentThreadIndexAtom(environmentId)).get(threadId);
      return thread === undefined ? null : presentThreadShell(environmentId, thread, null);
    });
  });
  const environmentThreadRefsAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ReadonlyArray<ScopedThreadRef> =>
      get(environmentThreadsAtom(environmentId)).map((t) => ({ environmentId, threadId: t.id })),
    ),
  );
  const threadRefsAtom = Atom.make((get): ReadonlyArray<ScopedThreadRef> =>
    Array.from(enabledEnvironmentIds(get(input.catalogValueAtom))).flatMap((id) =>
      get(environmentThreadRefsAtom(id)),
    ),
  );
  const emptyRefsByProject = Atom.make(EMPTY_THREAD_REFS_BY_PROJECT);
  const emptyChildInputs = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(EMPTY_THREAD_SHELLS);
  const emptySubagents = Atom.make(new Map());
  return {
    environmentThreadsAtom,
    environmentThreadIndexAtom,
    environmentThreadRefsAtom,
    environmentThreadRefsByProjectAtom: (_id: EnvironmentId) => emptyRefsByProject,
    threadRefsAtom,
    threadShellsAtom,
    visibleThreadShellsAtom: threadShellsAtom,
    hiddenThreadKeysAtom,
    anyEnvironmentHidingAtom,
    quietThreadShellsAtom: threadShellsAtom,
    navigationThreadShellsAtom: threadShellsAtom,
    delegatedUnderParentAtom: Atom.make((): ReadonlySet<string> => new Set()),
    pendingSubagentRequestsAtom: (_id: EnvironmentId) => emptySubagents,
    threadShellsForProjectRefsAtom: (_refs: ReadonlyArray<ScopedProjectRef>) =>
      Atom.make(EMPTY_THREAD_SHELLS),
    threadShellAtom: (ref: ScopedThreadRef) => threadShellAtomFamily(threadKey(ref)),
    quietThreadShellAtom: (ref: ScopedThreadRef) => threadShellAtomFamily(threadKey(ref)),
    childThreadInputsAtom: (_ref: ScopedThreadRef) => emptyChildInputs,
    sideChatsAtom: (_ref: ScopedThreadRef) => emptyChildInputs,
  };
}
