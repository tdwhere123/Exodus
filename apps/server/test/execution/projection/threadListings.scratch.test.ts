import { assert, it } from "@effect/vitest";
import type { ModelSelection } from "@exodus/contracts/execution";
import {
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  SqlitePersistence.layerMemory,
);

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

it.effect("thread listings preserve nullable projectId for native scratch threads", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const createdAt = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
    const settledAt = DateTime.makeUnsafe("2026-12-02T00:00:00.000Z");
    const scratchThreadId = ThreadId.make("thread:scratch-listing");
    const projectThreadId = ThreadId.make("thread:project-listing");
    const projectId = ProjectId.make("project:listing");

    const seedThread = (input: {
      readonly id: ThreadId;
      readonly projectId: ProjectId | null;
      readonly title: string;
    }) =>
      store.apply({
        id: EventId.make(`event:${input.id}:created`),
        type: "thread.created",
        threadId: input.id,
        occurredAt: createdAt,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: input.id,
          projectId: input.projectId,
          title: input.title,
          providerInstanceId: modelSelection.instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.id },
          forkedFrom: null,
          createdAt,
          updatedAt: settledAt,
          archivedAt: null,
          settledOverride: "settled",
          settledAt,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });

    yield* seedThread({ id: scratchThreadId, projectId: null, title: "Scratch listing" });
    yield* seedThread({ id: projectThreadId, projectId, title: "Project listing" });

    const shellIndex = yield* store.listActiveShellIndex();
    assert.equal(shellIndex.find((entry) => entry.id === scratchThreadId)?.projectId, null);
    assert.equal(shellIndex.find((entry) => entry.id === projectThreadId)?.projectId, projectId);

    const activeThreads = yield* store.listActiveThreads();
    assert.equal(activeThreads.find((entry) => entry.id === scratchThreadId)?.projectId, null);
    assert.equal(activeThreads.find((entry) => entry.id === projectThreadId)?.projectId, projectId);

    const before = { settledAt: "2026-12-10T00:00:00.000Z" };
    const olderPage = yield* store.listOlderSettledThreads({ before, limit: 10 });
    assert.sameMembers([...olderPage.threadIds], [scratchThreadId, projectThreadId]);

    const olderCounts = yield* store.listOlderSettledThreads({ before, limit: 0 });
    assert.sameDeepMembers(
      [...olderCounts.counts],
      [
        { projectId: null, count: 1 },
        { projectId, count: 1 },
      ],
    );
  }).pipe(Effect.provide(layerTest)),
);
