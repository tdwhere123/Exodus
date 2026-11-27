import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import {
  CommandReceiptStoreV2,
  type CommandReceiptV2,
  layer,
} from "../../../../src/execution/engine/journal/CommandReceiptStore.ts";

const acceptedAt = DateTime.makeUnsafe("2026-11-26T00:00:00.000Z");

const testLayer = layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

it.effect("persists and decodes structured result proofs while reading legacy null proofs", () =>
  Effect.gen(function* () {
    const store = yield* CommandReceiptStoreV2;
    const sql = yield* SqlClient.SqlClient;

    const resumeProof = {
      schemaVersion: 1,
      commandType: "queue.resume",
      target: { kind: "thread", threadId: ThreadId.make("th-1") },
      outcome: { kind: "resumed", resumedRunIds: [RunId.make("run-1"), RunId.make("run-2")] },
      queueVersion: 4,
      pauseVersion: 2,
      affectedRunIds: [RunId.make("run-1"), RunId.make("run-2")],
    } as const;

    const receipt: CommandReceiptV2 = {
      commandId: CommandId.make("cmd-resume"),
      threadId: ThreadId.make("th-1"),
      commandType: "queue.resume",
      acceptedAt,
      resultSequence: 10,
      status: "accepted",
      error: null,
      resultProof: resumeProof,
    };

    assert.isTrue(yield* store.insertIfAbsent(receipt));
    // Duplicate insertIfAbsent keeps the original proof intact.
    assert.isFalse(
      yield* store.insertIfAbsent({
        ...receipt,
        resultProof: {
          ...resumeProof,
          pauseVersion: 99,
        },
      }),
    );

    const loaded = Option.getOrUndefined(yield* store.getByCommandId(CommandId.make("cmd-resume")));
    assert.deepEqual(loaded?.resultProof, resumeProof);

    // Upsert with a new project receipt proof round-trips cleanly.
    const projectProof = {
      schemaVersion: 1,
      commandType: "project.create",
      target: { kind: "project", projectId: ProjectId.make("proj-1") },
      outcome: { kind: "accepted" },
      queueVersion: null,
      pauseVersion: null,
      affectedRunIds: [],
    } as const;
    yield* store.upsert({
      commandId: CommandId.make("cmd-project"),
      projectId: ProjectId.make("proj-1"),
      commandType: "project.create",
      acceptedAt,
      resultSequence: 11,
      status: "accepted",
      error: null,
      resultProof: projectProof,
    });
    const loadedProject = Option.getOrUndefined(
      yield* store.getProjectByCommandId(CommandId.make("cmd-project")),
    );
    assert.deepEqual(loadedProject?.resultProof, projectProof);

    // Legacy rows without result_proof_json decode with resultProof: null.
    yield* sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type
      ) VALUES (
        'cmd-legacy-null', 'thread', 'th-1', '2026-11-26T00:00:00.000Z', 1, 'accepted', NULL, 'legacy'
      )
    `;
    const legacy = Option.getOrUndefined(
      yield* store.getByCommandId(CommandId.make("cmd-legacy-null")),
    );
    assert.equal(legacy?.resultProof, null);

    // Accepted upsert omitting resultProof preserves an existing proof written in the same transaction.
    yield* store.upsert({
      commandId: CommandId.make("cmd-resume"),
      threadId: ThreadId.make("th-1"),
      commandType: "queue.resume",
      acceptedAt,
      resultSequence: 10,
      status: "accepted",
      error: null,
    });
    const preserved = Option.getOrUndefined(
      yield* store.getByCommandId(CommandId.make("cmd-resume")),
    );
    assert.deepEqual(preserved?.resultProof, resumeProof);
  }).pipe(Effect.provide(testLayer)),
);
