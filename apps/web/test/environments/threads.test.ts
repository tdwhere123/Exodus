import {
  PrimaryConnectionTarget,
  type EnvironmentCatalogState,
} from "@exodus/client-runtime/host/connection";
import {
  EnvironmentId,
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
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { createThreadShellAtoms } from "~/environments/threads";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");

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
