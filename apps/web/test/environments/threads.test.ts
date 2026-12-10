import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import {
  PrimaryConnectionTarget,
  type EnvironmentCatalogState,
} from "@exodus/client-runtime/host/connection";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import { makeThreadProjectionFixture } from "../test-fixtures";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { createRunningThreadKeepAliveAtom, createThreadShellAtoms } from "~/environments/threads";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");

type Status = "running" | "starting" | "preparing" | "queued" | "waiting" | "idle";
function shell(id: string, status: Status | null) {
  return { id: ThreadId.make(id), status: status ?? "idle" } satisfies Pick<
    OrchestrationV2ThreadShell,
    "id" | "status"
  >;
}
function detail(id: string, status: Status, overrides: Partial<EnvironmentThreadState> = {}) {
  const projection = makeThreadProjectionFixture();
  const threadId = ThreadId.make(id);
  const thread = {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs:
      status === "idle"
        ? []
        : [
            {
              id: RunId.make(`run-${id}`),
              threadId,
              ordinal: 1,
              providerInstanceId: projection.thread.providerInstanceId,
              modelSelection: projection.thread.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make(`message-${id}`),
              rootNodeId: null,
              activeAttemptId: null,
              status,
              requestedAt: projection.updatedAt,
              startedAt: null,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ],
  };
  return AsyncResult.success<EnvironmentThreadState>({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    data: Option.some(thread),
    ...overrides,
  });
}

function makeHarness() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const environmentIds = Atom.make<ReadonlyArray<EnvironmentId>>([LOCAL, REMOTE]).pipe(
    Atom.keepAlive,
  );
  const threads = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<ReturnType<typeof shell>>>([]).pipe(Atom.keepAlive),
  );
  const keys = new Set<string>();
  const states = Atom.family((_key: string) =>
    Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
      AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE),
    ),
  );
  const stateAtom = (environmentId: EnvironmentId, threadId: string) => {
    const key = `${environmentId}:${threadId}`;
    keys.add(key);
    return states(key);
  };
  const keepAlive = createRunningThreadKeepAliveAtom({
    environmentIdsAtom: environmentIds,
    threadsAtom: threads,
    stateAtom,
  });
  registry.mount(keepAlive);
  return {
    registry,
    environmentIds,
    threads,
    stateAtom,
    keepAlive,
    openStreams: () => {
      flush();
      return [...keys].filter((key) => registry.getNodes().has(states(key))).toSorted();
    },
  };
}

describe("createRunningThreadKeepAliveAtom", () => {
  it("keeps running threads open across shell updates and thread view visits", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [shell("a", "running"), shell("b", "idle"), shell("c", null)]);
    h.registry.set(h.threads(REMOTE), [shell("d", "starting")]);
    expect(h.openStreams()).toEqual(["local:a", "remote:d"]);

    const live = detail("a", "running");
    h.registry.set(h.stateAtom(LOCAL, "a"), live);
    h.registry.mount(h.stateAtom(LOCAL, "a"))();

    const kept = h.registry.get(h.keepAlive);
    h.registry.set(h.threads(LOCAL), [shell("a", "running"), shell("b", "idle")]);
    expect(h.registry.get(h.keepAlive)).toBe(kept);
    expect(h.openStreams()).toEqual(["local:a", "remote:d"]);
    expect(h.registry.get(h.stateAtom(LOCAL, "a"))).toBe(live);
  });

  it("holds a stopped thread until its own stream is live and shows the stop", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [
      shell("a", "running"),
      shell("b", "running"),
      shell("c", "running"),
    ]);
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "running"));
    h.registry.set(
      h.stateAtom(LOCAL, "c"),
      detail("c", "running", { status: "cached", error: Option.some("Could not sync.") }),
    );

    h.registry.set(h.threads(LOCAL), [shell("a", "idle"), shell("b", "idle"), shell("c", "idle")]);
    expect(h.openStreams()).toEqual(["local:a", "local:b"]);

    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "idle"));
    h.registry.set(h.stateAtom(LOCAL, "b"), detail("b", "idle", { status: "synchronizing" }));
    expect(h.openStreams()).toEqual(["local:b"]);
    h.registry.set(h.stateAtom(LOCAL, "b"), detail("b", "idle"));
    expect(h.openStreams()).toEqual([]);
  });

  it("follows environments that connect and go away", () => {
    const h = makeHarness();
    h.registry.set(h.environmentIds, [LOCAL]);
    h.registry.set(h.threads(REMOTE), [shell("d", "running")]);
    expect(h.openStreams()).toEqual([]);

    h.registry.set(h.environmentIds, [LOCAL, REMOTE]);
    expect(h.openStreams()).toEqual(["remote:d"]);

    h.registry.set(h.stateAtom(REMOTE, "d"), detail("d", "running"));
    h.registry.set(h.threads(REMOTE), [shell("d", "idle")]);
    expect(h.openStreams()).toEqual(["remote:d"]);
    h.registry.set(h.environmentIds, [LOCAL]);
    expect(h.openStreams()).toEqual([]);
  });
});

function wireThreadShell(
  id: string,
  projectId: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
  const threadId = ThreadId.make(id);
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: threadId,
    projectId: ProjectId.make(projectId),
    title: `Thread ${id}`,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    queuePause: { version: 0, hold: null },
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: 0,
    visibleItemCount: 0,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeCatalog(ids: readonly EnvironmentId[]): EnvironmentCatalogState {
  return {
    isReady: true,
    entries: new Map(
      ids.map((environmentId) => [
        environmentId,
        {
          target: new PrimaryConnectionTarget({
            environmentId,
            label: environmentId,
            httpBaseUrl: `https://${environmentId}.example.test`,
            wsBaseUrl: `wss://${environmentId}.example.test`,
          }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  };
}

describe("createThreadShellAtoms", () => {
  it("suppresses streaming-only ticks on active quiet shells and exposes changes once idle", () => {
    const registry = AtomRegistry.make();
    const catalog = Atom.make(makeCatalog([LOCAL])).pipe(Atom.keepAlive);
    const snapshots = Atom.family((_envId: EnvironmentId) =>
      Atom.make<OrchestrationV2ShellSnapshot | null>(null).pipe(Atom.keepAlive),
    );
    const shells = createThreadShellAtoms({ catalogValueAtom: catalog, snapshotAtom: snapshots });
    const quiet = shells.quietThreadShellsAtom;
    registry.mount(quiet);

    const t0 = wireThreadShell("t1", "p1", {
      status: "running",
      latestRunId: RunId.make("r1"),
      activeRunId: RunId.make("r1"),
      itemCount: 0,
      visibleItemCount: 0,
    });
    registry.set(snapshots(LOCAL), {
      schemaVersion: 1,
      snapshotSequence: 1,
      projects: [],
      threads: [t0],
      archivedThreads: [],
    });
    const first = registry.get(quiet);
    expect(first).toHaveLength(1);

    // Zero-crossing of itemCount propagates immediately even while running.
    const t1 = {
      ...t0,
      itemCount: 1,
      visibleItemCount: 1,
      updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:01.000Z"),
    };
    registry.set(snapshots(LOCAL), {
      schemaVersion: 1,
      snapshotSequence: 2,
      projects: [],
      threads: [t1],
      archivedThreads: [],
    });
    const started = registry.get(quiet);
    expect(started).not.toBe(first);

    // Subsequent positive streaming ticks stay quiet while active.
    const t2 = {
      ...t1,
      itemCount: 4,
      visibleItemCount: 3,
      updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:02.000Z"),
    };
    registry.set(snapshots(LOCAL), {
      schemaVersion: 1,
      snapshotSequence: 3,
      projects: [],
      threads: [t2],
      archivedThreads: [],
    });
    expect(registry.get(quiet)).toBe(started);

    // Once idle, updated fields become visible.
    const t3 = { ...t2, status: "idle" as const, activeRunId: null };
    registry.set(snapshots(LOCAL), {
      schemaVersion: 1,
      snapshotSequence: 4,
      projects: [],
      threads: [t3],
      archivedThreads: [],
    });
    const settled = registry.get(quiet);
    expect(settled).not.toBe(started);
    expect(settled[0]?.itemCount).toBe(4);
    registry.dispose();
  });

  it("filters and deduplicates thread shells by scoped project refs", () => {
    const registry = AtomRegistry.make();
    const catalog = Atom.make(makeCatalog([LOCAL, REMOTE])).pipe(Atom.keepAlive);
    const snapshots = Atom.family((_envId: EnvironmentId) =>
      Atom.make<OrchestrationV2ShellSnapshot | null>(null).pipe(Atom.keepAlive),
    );
    const shells = createThreadShellAtoms({ catalogValueAtom: catalog, snapshotAtom: snapshots });
    registry.set(snapshots(LOCAL), {
      schemaVersion: 1,
      snapshotSequence: 1,
      projects: [],
      threads: [wireThreadShell("a", "p1"), wireThreadShell("b", "p2")],
      archivedThreads: [],
    });
    registry.set(snapshots(REMOTE), {
      schemaVersion: 1,
      snapshotSequence: 1,
      projects: [],
      threads: [wireThreadShell("c", "p1")],
      archivedThreads: [],
    });

    const p1 = ProjectId.make("p1");
    const filtered = registry.get(
      shells.threadShellsForProjectRefsAtom([
        { environmentId: LOCAL, projectId: p1 },
        { environmentId: LOCAL, projectId: p1 },
        { environmentId: REMOTE, projectId: p1 },
      ]),
    );
    expect(filtered.map((t) => `${t.environmentId}:${t.id}`)).toEqual([
      `${LOCAL}:a`,
      `${REMOTE}:c`,
    ]);
    registry.dispose();
  });
});
