import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ReceiptId,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import {
  fingerprintRequest,
  insertInternalReceipt,
  readInternalReceipt,
} from "../../../../src/protocol/command/CommandReceipts.ts";
import {
  CommandReceiptStoreV2,
  readNativeControlReceipt,
  type CommandReceiptV2,
  layer,
} from "../../../../src/execution/engine/journal/CommandReceiptStore.ts";

const acceptedAt = DateTime.makeUnsafe("2026-11-26T00:00:00.000Z");

const testLayer = layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

it.effect(
  "keeps product and native keys independent and rolls back both receipt kinds together",
  () =>
    Effect.gen(function* () {
      const store = yield* CommandReceiptStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const key = "shared-receipt-key";
      const native: CommandReceiptV2 = {
        commandId: CommandId.make(key),
        threadId: ThreadId.make("receipt-owner"),
        commandType: "thread.create",
        acceptedAt,
        resultSequence: 1,
        status: "accepted",
        error: null,
      };
      const product = {
        requestId: RequestId.make(key),
        receiptId: ReceiptId.make("product-receipt"),
        createdAt: DateTime.formatIso(acceptedAt),
        outcome: { kind: "success", value: null },
      } as const;
      const fingerprint = fingerprintRequest({ command: "fixture", payload: {} });
      const insertProduct = insertInternalReceipt(sql, "fixture", fingerprint, product, {
        attemptId: null,
        nativeCommands: [],
      });
      const writeBoth = Effect.gen(function* () {
        yield* insertProduct;
        assert.isTrue(yield* store.insertIfAbsent(native));
      });
      yield* sql
        .withTransaction(writeBoth.pipe(Effect.andThen(Effect.fail("abort"))))
        .pipe(Effect.flip);
      assert.deepEqual(yield* sql`SELECT * FROM exodus_command_receipts`, []);
      yield* sql.withTransaction(writeBoth);
      assert.equal(
        (yield* readInternalReceipt(sql, product.requestId))?.receipt.receiptId,
        product.receiptId,
      );
      assert.deepEqual(Option.getOrThrow(yield* store.getByCommandId(native.commandId)), {
        ...native,
        resultProof: null,
      });
      assert.isFalse(
        yield* store.insertIfAbsent({ ...native, threadId: ThreadId.make("foreign") }),
      );
      assert.equal((yield* Effect.flip(insertProduct))._tag, "SqlError");
      // A row cannot claim both authorities, nor omit the mandatory fields of either kind.
      yield* sql`UPDATE exodus_command_receipts SET command_id = 'mixed'
      WHERE request_id = ${key}`.pipe(Effect.flip);
      yield* sql`INSERT INTO exodus_command_receipts (request_id)
      VALUES ('incomplete-product')`.pipe(Effect.flip);
      yield* sql`INSERT INTO exodus_command_receipts (command_id)
      VALUES ('incomplete-native')`.pipe(Effect.flip);
      assert.deepEqual(yield* sql`SELECT count(*) AS count FROM exodus_command_receipts`, [
        { count: 2 },
      ]);
    }).pipe(Effect.provide(testLayer)),
);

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

    // A new project receipt proof round-trips cleanly.
    const projectProof = {
      schemaVersion: 1,
      commandType: "project.create",
      target: { kind: "project", projectId: ProjectId.make("proj-1") },
      outcome: { kind: "accepted" },
      queueVersion: null,
      pauseVersion: null,
      affectedRunIds: [],
    } as const;
    yield* store.insertIfAbsent({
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
      INSERT INTO exodus_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type
      ) VALUES (
        'cmd-legacy-null', 'thread', 'th-1', '2026-11-26T00:00:00.000Z', 1, 'accepted', NULL, 'legacy'
      )
    `;
    const legacy = Option.getOrUndefined(
      yield* store.getByCommandId(CommandId.make("cmd-legacy-null")),
    );
    assert.equal(legacy?.resultProof, null);

    assert.deepEqual(yield* sql.withTransaction(store.lookupForCommit(receipt.commandId)), loaded);
    assert.deepEqual(
      yield* sql.withTransaction(store.lookupForCommit(CommandId.make("cmd-project"))),
      loadedProject,
    );
    assert.instanceOf(yield* Effect.flip(store.lookupForCommit(receipt.commandId)), Error);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("never treats a foreign native receipt as a missing control to dispatch again", () =>
  Effect.gen(function* () {
    const store = yield* CommandReceiptStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const commandId = CommandId.make("native-control");
    const threadId = ThreadId.make("thread-1");
    const command = { commandId, threadId, type: "run.interrupt" };
    assert.isUndefined(yield* readNativeControlReceipt(sql, command));
    const receipt = {
      commandId,
      threadId,
      commandType: command.type,
      acceptedAt,
      resultSequence: 2,
      status: "rejected",
      error: "not running",
    } as const;
    yield* store.insertIfAbsent(receipt);
    assert.deepEqual(yield* readNativeControlReceipt(sql, command), {
      status: "rejected",
      error: "not running",
      proof: null,
    });
    for (const foreign of [
      { ...command, type: "queue.clear" },
      { ...command, threadId: ThreadId.make("thread-2") },
    ]) {
      assert.deepEqual(yield* readNativeControlReceipt(sql, foreign).pipe(Effect.flip), {
        _tag: "internal_fault",
      });
    }
    const projectCommandId = CommandId.make("project-command");
    yield* store.insertIfAbsent({
      commandId: projectCommandId,
      commandType: command.type,
      projectId: ProjectId.make(threadId),
      acceptedAt,
      resultSequence: 3,
      status: "accepted",
      error: null,
    });
    assert.isTrue(Option.isNone(yield* store.getByCommandId(projectCommandId)));
    assert.deepEqual(
      yield* readNativeControlReceipt(sql, { ...command, commandId: projectCommandId }).pipe(
        Effect.flip,
      ),
      { _tag: "internal_fault" },
    );
  }).pipe(Effect.provide(testLayer)),
);
