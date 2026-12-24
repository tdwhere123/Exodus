// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the exact synchronous SHA-256 digest against known JSON bytes.
import * as NodeCrypto from "node:crypto";
import { assert, it } from "@effect/vitest";
import { SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import type { ExecutionDomainEvent, ExecutionServerCommand } from "@exodus/contracts/execution";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  CommandId,
  EventId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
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
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { expect } from "vite-plus/test";

import {
  makeAcceptedQueueStart,
  queueResultProof,
  validateQueueResultProof,
} from "../../../src/execution/kernel/queueProof.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import {
  UnifiedCommandReceiptStore,
  canonicalJsonDigest,
  encodeReceiptOutcome,
  fingerprintRequest,
  insertInternalReceipt,
  layer,
  readInternalReceipt,
  readNativeControlReceipt,
  type ThreadCommandReceipt,
} from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";

const acceptedAt = DateTime.makeUnsafe("2026-11-26T00:00:00.000Z");

const testLayer = layer.pipe(Layer.provideMerge(Sqlite.layerMemory));

it.effect.each([{ secret: "x" }, 123] as const)(
  "encodeOutcome keeps SchemaError for untyped attempt IDs in the result payload (%j)",
  (attemptId) =>
    Effect.gen(function* () {
      const error = yield* encodeReceiptOutcome({
        requestId: RequestId.make("request:encode-outcome"),
        receiptId: ReceiptId.make("receipt:encode-outcome"),
        command: SetBotSkillsConfigCommand,
        createdAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
        outcome: { kind: "success", value: { attemptId } },
      } as unknown as CommandReceipt).pipe(Effect.flip);
      assert.isTrue(Schema.isSchemaError(error));
    }),
);

it("preserves command receipt byte order and normalizes undefined in rich action digests", () => {
  const samples: ReadonlyArray<readonly [Schema.Json, string]> = [
    [null, "null"],
    [true, "true"],
    [-0, "0"],
    [["\n", false, 42, null], '["\\n",false,42,null]'],
    [{ z: { b: 2, a: 1 }, a: [], b: {} }, '{"a":[],"b":{},"z":{"a":1,"b":2}}'],
    [{ 2: "two", 10: "ten", ["__proto__"]: null }, '{"10":"ten","2":"two","__proto__":null}'],
  ];
  for (const [value, canonical] of samples) {
    const digest = NodeCrypto.createHash("sha256").update(canonical).digest("hex");
    expect(canonicalJsonDigest(value)).toBe(digest);
  }
  expect(
    canonicalJsonDigest({ list: [undefined, { omitted: undefined }], omitted: undefined }),
  ).toBe(canonicalJsonDigest({ list: [null, {}] }));
});

it.effect(
  "keeps product and native keys independent and rolls back both receipt kinds together",
  () =>
    Effect.gen(function* () {
      const store = yield* UnifiedCommandReceiptStore;
      const sql = yield* SqlClient.SqlClient;
      const key = "shared-receipt-key";
      const native: ThreadCommandReceipt = {
        commandId: CommandId.make(key),
        threadId: ThreadId.make("receipt-owner"),
        commandType: "thread.create",
        acceptedAt,
        resultSequence: NonNegativeInt.make(1),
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
    const store = yield* UnifiedCommandReceiptStore;
    const sql = yield* SqlClient.SqlClient;

    const resumeProof = {
      schemaVersion: 1,
      commandType: "queue.resume",
      target: { kind: "thread", threadId: ThreadId.make("th-1") },
      outcome: { kind: "resumed", resumedRunIds: [RunId.make("run-1"), RunId.make("run-2")] },
      queueVersion: NonNegativeInt.make(4),
      pauseVersion: PositiveInt.make(2),
      affectedRunIds: [RunId.make("run-1"), RunId.make("run-2")],
    } as const;

    const receipt: ThreadCommandReceipt = {
      commandId: CommandId.make("cmd-resume"),
      threadId: ThreadId.make("th-1"),
      commandType: "queue.resume",
      acceptedAt,
      resultSequence: NonNegativeInt.make(10),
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
          pauseVersion: PositiveInt.make(99),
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
      resultSequence: NonNegativeInt.make(11),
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
    const store = yield* UnifiedCommandReceiptStore;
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
      resultSequence: NonNegativeInt.make(2),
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
      resultSequence: NonNegativeInt.make(3),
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

it.effect(
  "exposes unified service methods for product/internal receipts and satisfies deferrable grant FKs",
  () =>
    Effect.gen(function* () {
      const store = yield* UnifiedCommandReceiptStore;
      const sql = yield* SqlClient.SqlClient;
      const requestId = RequestId.make("req:grant-fk-check");
      const receiptId = ReceiptId.make("rcpt:grant-fk-check");
      const fingerprint = fingerprintRequest({
        command: "internal.grant.test",
        payload: { grantId: "grant:1" },
      });

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO exodus_bots (
              bot_id, name, identity_color, lifecycle, version, created_at, updated_at
            ) VALUES (
              'bot:fk-1', 'FK Bot', '#3b82f6', 'active', 1,
              '2026-11-26T00:00:00.000Z', '2026-11-26T00:00:00.000Z'
            )
          `;
          const ceilingJson = JSON.stringify({
            schemaVersion: 1,
            sourceSelectors: [],
            triggers: [],
            allowedActions: [],
            allowedToolIds: [],
            runtimeCeiling: {},
            allowedAudiences: [],
            minIntervalMs: 0,
            quotaWindowMs: 60000,
            maxRunsPerWindow: 5,
            maxCostUnitsPerWindow: null,
            maxConcurrency: 1,
            maxDepth: 1,
            maxFanOut: 1,
            allowWebhook: false,
            allowOfflineCatchup: false,
          });
          // Insert grant BEFORE receipt to exercise DEFERRABLE INITIALLY DEFERRED FK
          yield* sql`
            INSERT INTO exodus_automation_grants (
              grant_id, bot_id, project_id, ceiling_json, revision, revoked_at,
              command_request_id, created_at, updated_at
            ) VALUES (
              'grant:fk-1', 'bot:fk-1', NULL, ${ceilingJson}, 1, NULL,
              ${requestId}, '2026-11-26T00:00:00.000Z', '2026-11-26T00:00:00.000Z'
            )
          `;
          yield* store.insertInternalRequestReceipt(
            "internal.grant.test",
            fingerprint,
            {
              requestId,
              receiptId,
              createdAt: DateTime.formatIso(acceptedAt),
              outcome: { kind: "success", value: { ok: true } },
            },
            { attemptId: null, nativeCommands: [] },
          );
        }),
      );

      const stored = yield* store.readInternalRequestReceipt(requestId);
      assert.equal(stored?.receipt.receiptId, receiptId);
      assert.equal(stored?.requestDigest, fingerprint.requestDigest);
      const fkViolations = yield* sql`PRAGMA foreign_key_check`;
      assert.deepEqual(fkViolations, []);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "replays queue proofs after event pruning and rejects mismatched pauseVersion or heldQueueDisposition",
  () =>
    Effect.gen(function* () {
      const store = yield* UnifiedCommandReceiptStore;
      const threadId = ThreadId.make("th:pruned-replay");
      const run1 = RunId.make("run:pruned-1");
      const run2 = RunId.make("run:pruned-2");
      const resumeCmd = {
        type: "queue.resume" as const,
        commandId: CommandId.make("cmd:pruned-resume"),
        threadId,
        expectedPauseVersion: PositiveInt.make(3),
      };
      const releaseEvent: ExecutionDomainEvent = {
        type: "thread.queue-pause-updated",
        eventId: EventId.make("evt:release-1"),
        sequence: NonNegativeInt.make(7),
        threadId,
        commandId: resumeCmd.commandId,
        occurredAt: "2026-11-26T00:00:00.000Z",
        payload: {
          threadId,
          version: PositiveInt.make(4),
          hold: null,
        },
        resumedRunIds: [run1, run2],
      } as unknown as ExecutionDomainEvent;

      const proof = queueResultProof(resumeCmd, [releaseEvent]);
      assert.isDefined(proof);
      assert.equal(proof!.pauseVersion, 4);
      assert.deepEqual(proof!.outcome, { kind: "resumed", resumedRunIds: [run1, run2] });

      const receipt: ThreadCommandReceipt = {
        commandId: resumeCmd.commandId,
        threadId,
        commandType: resumeCmd.type,
        acceptedAt,
        resultSequence: NonNegativeInt.make(7),
        status: "accepted",
        error: null,
        resultProof: proof,
      };
      assert.isTrue(yield* store.insertIfAbsent(receipt));
      // Simulate 24h pruning: no events exist in journal, only the stored receipt proof.
      const loaded = Option.getOrThrow(yield* store.getByCommandId(resumeCmd.commandId));

      const startedReleased: Array<{
        threadId: ThreadId;
        runIds: ReadonlyArray<RunId>;
        replay: boolean;
        pauseVersion: number | undefined;
      }> = [];
      const startAcceptedQueue = makeAcceptedQueueStart({
        projectionStore: {
          getThread: () =>
            Effect.succeed({ queuePause: { version: PositiveInt.make(4), hold: null } }),
        },
        queue: {
          startSelected: () => Effect.void,
          startReleased: (tId, runIds, replay, pauseVersion) =>
            Effect.sync(() => {
              startedReleased.push({
                threadId: tId,
                runIds: [...runIds],
                replay,
                pauseVersion,
              });
            }),
        },
      });

      yield* startAcceptedQueue(resumeCmd, loaded, true);
      assert.deepEqual(startedReleased, [
        { threadId, runIds: [run1, run2], replay: true, pauseVersion: 4 },
      ]);

      // Forged replay with wrong expectedPauseVersion must be rejected.
      const wrongPauseErr = yield* validateQueueResultProof(
        { ...resumeCmd, expectedPauseVersion: PositiveInt.make(9) },
        loaded,
        loaded.resultProof!,
      ).pipe(Effect.flip);
      assert.equal(wrongPauseErr._tag, "OrchestratorDispatchError");

      // Held message.dispatch replay with mismatched disposition must be rejected.
      const heldDispatchCmd: ExecutionServerCommand = {
        type: "message.dispatch",
        commandId: CommandId.make("cmd:pruned-held"),
        threadId,
        messageId: MessageId.make("msg:pruned-held"),
        text: "continue",
        heldQueueDisposition: {
          action: "clear_and_send",
          expectedPauseVersion: PositiveInt.make(3),
        },
        createdAt: "2026-11-26T00:00:00.000Z",
      } as unknown as ExecutionServerCommand;
      const wrongDispositionErr = yield* validateQueueResultProof(
        heldDispatchCmd,
        { threadId },
        {
          ...proof!,
          commandType: "message.dispatch",
          outcome: { kind: "resumed", resumedRunIds: [run1] },
        },
      ).pipe(Effect.flip);
      assert.equal(wrongDispositionErr._tag, "OrchestratorDispatchError");
    }).pipe(Effect.provide(testLayer)),
);

it.effect("pins receipt-only Stop commands idempotently without overwriting on retry", () =>
  Effect.gen(function* () {
    const store = yield* UnifiedCommandReceiptStore;
    const stopCmdId = CommandId.make("cmd:stop-pin");
    const threadId = ThreadId.make("th:stop-pin");
    const initial: ThreadCommandReceipt = {
      commandId: stopCmdId,
      threadId,
      commandType: "run.stop",
      acceptedAt,
      resultSequence: NonNegativeInt.make(5),
      status: "accepted",
      error: null,
      resultProof: null,
    };
    assert.isTrue(yield* store.insertIfAbsent(initial));
    assert.isFalse(
      yield* store.insertIfAbsent({
        ...initial,
        resultSequence: NonNegativeInt.make(99),
        status: "rejected",
        error: "retry-should-not-overwrite",
      }),
    );
    const persisted = Option.getOrThrow(yield* store.getByCommandId(stopCmdId));
    assert.equal(persisted.resultSequence, 5);
    assert.equal(persisted.status, "accepted");
    assert.isNull(persisted.error);
  }).pipe(Effect.provide(testLayer)),
);
