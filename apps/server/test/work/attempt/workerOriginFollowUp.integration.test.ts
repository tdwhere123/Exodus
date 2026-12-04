import { assert, it } from "@effect/vitest";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  ConversationId,
  MessageId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { workerContinuationSnapshotPrefix } from "../../../src/execution/binding/executionDispatch.ts";
import { ThreadManagementService } from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  WorkReconciler,
  layer as workReconcilerLayer,
} from "../../../src/work/attempt/workReconciler.ts";
import { reconcileWorkOnStartup } from "../../../src/work/attempt/workRecovery.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
} from "../../../src/work/item/workStore.ts";

const t1 = "2026-11-26T00:00:00.000Z";
const botId = BotId.make("bot-origin-follow-up");
const origin = {
  conversationId: ConversationId.make("conv-origin-follow-up"),
  bindingId: BindingId.make("bind-origin-follow-up"),
  messageId: null,
  initiator: { kind: "bot" as const, botId },
  audience: { kind: "bot_private" as const, botId },
};
const originThreadId = ThreadId.make("thread-origin-follow-up");

type OriginNotice = {
  readonly messageId: string;
  readonly text: string;
  readonly threadId: string;
  readonly dispatchMode: string | undefined;
  readonly createdBy: string | undefined;
  readonly creationSource: string | undefined;
};

const databaseLayer = OrchestrationEventStore.layer.pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const snapshotJson = (
  snapshotId: ExecutionSnapshotId,
  childThreadId: ThreadId,
  bindingId: BindingId,
) =>
  JSON.stringify({
    snapshotId,
    bindingId,
    bindingGeneration: 1,
    conversationId: origin.conversationId,
    projectId: null,
    t3ThreadId: childThreadId,
    workspaceIdentity: {
      cwdSource: "override",
      cwd: "/isolated/follow-up",
      trackedRoots: [],
      extraRoots: [],
    },
    modelSelection: { instanceId: "pi", model: "local/baseline", effort: "off" },
    allowedToolIds: ["tool_search"],
    toolPolicyRevision: 1,
    allowedSkillIds: [],
    personaVersionRefs: {
      publicBaselineVersion: null,
      aboutMeVersion: null,
      selfAgreementVersion: null,
      selfHabitsVersion: null,
    },
    createdAt: t1,
  });

const seedPlatform = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES (${botId}, 'Orchid', 'sage', 'active', 1, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES (${origin.conversationId}, 'main', ${botId}, NULL, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${origin.bindingId}, ${origin.conversationId}, ${botId}, 'bot_main', 1, NULL,
      '/scratch', ${originThreadId}, 'valid', 1, ${t1}, ${t1}
    )
  `;
});

const admitUnknownWorker = (name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const attemptId = WorkAttemptId.make(`attempt-${name}`);
    const workItemId = WorkItemId.make(`work-${name}`);
    const bindingId = BindingId.make(`bind-${name}`);
    const childThreadId = ThreadId.make(`thread-${name}`);
    const snapshotId = ExecutionSnapshotId.make(`snap-${name}`);
    yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id,
        cwd, thread_id, status, version, created_at, updated_at
      ) VALUES (
        ${bindingId}, ${origin.conversationId}, ${botId}, 'ephemeral_worker', 1, NULL,
        '/isolated/follow-up', ${childThreadId}, 'valid', 1, ${t1}, ${t1}
      )
    `;
    yield* sql`
      INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
      VALUES (${snapshotId}, ${snapshotJson(snapshotId, childThreadId, bindingId)})
    `;
    yield* createWorkItemWithInitialAttemptInTx({
      workItemId,
      goal: `Follow up ${name}`,
      completionCondition: "Report the terminal outcome",
      origin,
      responsibleBotId: botId,
      projectId: null,
      attemptId,
      bindingId,
      childThreadId,
      launchMode: "idle_standalone",
      parentRunId: null,
      delegatedTaskId: null,
      executionSnapshotId: snapshotId,
      now: t1,
    });
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        available_at, created_at, updated_at
      ) VALUES (
        ${`effect-${name}`}, ${`command-${name}`}, ${childThreadId}, 'exodus.native.dispatch',
        ${JSON.stringify({ message: { worker: { attemptId } } })}, 'running', ${t1}, ${t1}, ${t1}
      )
    `;
    return { attemptId, workItemId, bindingId, childThreadId, snapshotId };
  });

const obligationKind = (attemptId: WorkAttemptId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly kind: string }>`
      SELECT kind FROM exodus_work_origin_confirmations WHERE attempt_id = ${attemptId}
    `;
    return row?.kind ?? null;
  });

const insertRun = (input: {
  readonly runId: RunId;
  readonly threadId: ThreadId;
  readonly ordinal: number;
  readonly status: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
      ) VALUES (
        ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', ${input.status}, ${t1}, '{}', 'pi'
      )
    `;
  });

const insertAssistant = (input: {
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly text: string;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (
        ${input.messageId}, ${input.threadId}, ${input.runId}, 'assistant', 0, ${t1}, ${t1},
        ${JSON.stringify({ text: input.text })}
      )
    `;
  });

it.effect("keeps the confirmed follow-up until the Bot receives the continuation result", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* admitUnknownWorker("running");
    const notices: OriginNotice[] = [];
    let failConfirmed = false;
    const threads = Layer.mock(ThreadManagementService)({
      dispatch: (command) => {
        if (command.type !== "message.dispatch") return Effect.void;
        const messageId = String(command.messageId);
        if (messageId.startsWith("worker-result:") && failConfirmed) {
          failConfirmed = false;
          return Effect.fail(new Error("origin thread unavailable"));
        }
        notices.push({
          messageId,
          text: command.text,
          threadId: command.threadId,
          dispatchMode: command.dispatchMode.type,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
        });
        return Effect.void;
      },
    });
    const reconcilerLayer = workReconcilerLayer.pipe(
      Layer.provide(threads),
      Layer.provide(OrchestrationEventStore.layer),
    );
    const confirmed = () =>
      notices.filter((notice) => notice.messageId.startsWith("worker-result:"));
    const waitUntil = (ready: () => boolean, label: string) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 40; attempt++) {
          if (ready()) return;
          yield* TestClock.adjust("25 millis");
        }
        return yield* Effect.die(`${label}: ${JSON.stringify(notices)}`);
      });

    yield* reconcileWorkOnStartup();
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "dispatch_unknown");
    assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
    assert.deepEqual(notices, []);

    const admissionRunId = RunId.make("run-admission");
    const continuationRunId = RunId.make("run-continuation");
    yield* Effect.gen(function* () {
      const reconciler = yield* WorkReconciler;
      yield* waitUntil(
        () => notices.some((notice) => notice.messageId.startsWith("worker-unconfirmed:")),
        "unconfirmed notice was not sent",
      );
      for (
        let attempt = 0;
        attempt < 10 && (yield* obligationKind(worker.attemptId)) !== "confirmed";
        attempt++
      ) {
        yield* TestClock.adjust("10 millis");
      }
      const unconfirmed = notices.filter((notice) =>
        notice.messageId.startsWith("worker-unconfirmed:"),
      );
      assert.equal(unconfirmed.length, 1);
      assert.equal(
        unconfirmed[0]?.text,
        "Native Worker dispatch could not be confirmed. The outcome is unconfirmed. Retry is disabled until reconciliation.",
      );
      assert.equal(unconfirmed[0]?.threadId, originThreadId);
      assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "dispatch_unknown");
      assert.equal(yield* obligationKind(worker.attemptId), "confirmed");

      const sql = yield* SqlClient.SqlClient;
      yield* insertRun({
        runId: admissionRunId,
        threadId: worker.childThreadId,
        ordinal: 1,
        status: "running",
      });
      yield* sql`
          UPDATE exodus_execution_snapshots SET run_id = ${admissionRunId}
          WHERE snapshot_id = ${worker.snapshotId}
        `;
      yield* insertAssistant({
        messageId: MessageId.make("msg-admission-draft"),
        threadId: worker.childThreadId,
        runId: admissionRunId,
        text: "Admission draft that is not the terminal result.",
      });
      yield* reconciler.settle(worker.childThreadId);
      const running = yield* readWorkAttemptInTx(worker.attemptId);
      assert.equal(running?.phase, "result_pending");
      assert.equal(running?.runId, admissionRunId);
      assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
      assert.equal(confirmed().length, 0);

      yield* insertRun({
        runId: continuationRunId,
        threadId: worker.childThreadId,
        ordinal: 2,
        status: "completed",
      });
      const continuationSnapshotId = ExecutionSnapshotId.make(
        `${workerContinuationSnapshotPrefix(worker.snapshotId)}resume`,
      );
      yield* sql`
          INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
          VALUES (
            ${continuationSnapshotId},
            ${snapshotJson(continuationSnapshotId, worker.childThreadId, worker.bindingId)}
          )
        `;
      yield* sql`
          UPDATE exodus_execution_snapshots SET run_id = ${continuationRunId}
          WHERE snapshot_id = ${continuationSnapshotId}
        `;
      yield* insertAssistant({
        messageId: MessageId.make("msg-continuation"),
        threadId: worker.childThreadId,
        runId: continuationRunId,
        text: "Continuation finished cleanly.",
      });
      failConfirmed = true;
      const failedSend = yield* reconciler.settle(worker.childThreadId).pipe(Effect.exit);
      assert.equal(failedSend._tag, "Failure");
      const committed = yield* readWorkAttemptInTx(worker.attemptId);
      assert.equal(committed?.phase, "result_committed");
      assert.equal(committed?.terminalOutcome, "completed");
      assert.equal(committed?.runId, admissionRunId);
      assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
      assert.equal(confirmed().length, 0);
    }).pipe(Effect.provide(reconcilerLayer));

    yield* Effect.gen(function* () {
      const reconciler = yield* WorkReconciler;
      yield* waitUntil(() => confirmed().length === 1, "confirmed follow-up was not sent");
      assert.equal(confirmed().length, 1);
      assert.equal(confirmed()[0]?.threadId, originThreadId);
      assert.equal(confirmed()[0]?.dispatchMode, "queue_after_active");
      assert.equal(confirmed()[0]?.createdBy, "agent");
      assert.equal(confirmed()[0]?.creationSource, "server");
      assert.equal(
        confirmed()[0]?.text,
        "Continuation finished cleanly. The outcome is confirmed: completed.",
      );
      assert.equal(yield* obligationKind(worker.attemptId), null);
      yield* reconciler.settle(worker.childThreadId);
      assert.equal(confirmed().length, 1);
    }).pipe(Effect.provide(reconcilerLayer));
  }).pipe(Effect.provide(databaseLayer)),
);

it.effect(
  "startup recovery can commit a terminal outcome before the origin follow-up is sent",
  () =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const notices: OriginNotice[] = [];
      const threads = Layer.mock(ThreadManagementService)({
        dispatch: (command) => {
          if (command.type !== "message.dispatch") return Effect.void;
          notices.push({
            messageId: String(command.messageId),
            text: command.text,
            threadId: command.threadId,
            dispatchMode: command.dispatchMode.type,
            createdBy: command.createdBy,
            creationSource: command.creationSource,
          });
          return Effect.void;
        },
      });
      const reconcilerLayer = workReconcilerLayer.pipe(
        Layer.provide(threads),
        Layer.provide(OrchestrationEventStore.layer),
      );
      const statuses = ["failed", "cancelled", "interrupted"] as const;
      for (const status of statuses) {
        const worker = yield* admitUnknownWorker(status);
        yield* reconcileWorkOnStartup();
        assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "dispatch_unknown");
        assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
        const runId = RunId.make(`run-${status}`);
        const sql = yield* SqlClient.SqlClient;
        yield* insertRun({
          runId,
          threadId: worker.childThreadId,
          ordinal: 1,
          status,
        });
        yield* sql`
          UPDATE exodus_execution_snapshots SET run_id = ${runId}
          WHERE snapshot_id = ${worker.snapshotId}
        `;
        yield* reconcileWorkOnStartup();
        const committed = yield* readWorkAttemptInTx(worker.attemptId);
        assert.equal(committed?.phase, "result_committed");
        assert.equal(committed?.terminalOutcome, status);
        assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
        assert.equal(
          notices.filter((notice) => notice.messageId.endsWith(worker.attemptId)).length,
          0,
        );

        yield* Effect.gen(function* () {
          const delivered = () =>
            notices.filter((notice) => notice.messageId.endsWith(worker.attemptId));
          for (let attempt = 0; attempt < 40 && delivered().length < 2; attempt++) {
            yield* TestClock.adjust("25 millis");
          }
          assert.deepEqual(
            delivered().map((notice) => notice.text),
            [
              "Native Worker dispatch could not be confirmed. The outcome is unconfirmed. Retry is disabled until reconciliation.",
              `The outcome is confirmed: ${status}.`,
            ],
          );
          assert.equal(yield* obligationKind(worker.attemptId), null);
        }).pipe(Effect.provide(reconcilerLayer));
      }
    }).pipe(Effect.provide(databaseLayer)),
);
