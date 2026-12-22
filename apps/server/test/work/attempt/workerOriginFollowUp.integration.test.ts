import { mockWorkThreadCommands } from "../../testkit/work/workThreadCommands.ts";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ExecutionSnapshotId, type ExecutionServerCommand } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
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
import {
  nativeCommandReferences,
  type ExodusDispatchEffect,
} from "../../../src/protocol/command/DispatchEffect.ts";
import { DispatchExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { makeBindingSend } from "../../../src/execution/commands/dispatch/bindingSend.ts";
import { workerContinuationSnapshotPrefix } from "../../../src/execution/binding/continuation/workerRunLineage.ts";
import {
  ThreadManagementProviderInstanceDisabledError,
  ThreadManagementService,
} from "../../../src/execution/threads/ThreadManagementService.ts";
import * as StartupBarriers from "../../../src/execution/recovery/startupBarriers.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  WorkReconciler,
  layer as workReconcilerLayer,
} from "../../../src/work/attempt/workReconciler.ts";
import { reconcileWorkOnStartup } from "../../../src/work/attempt/workRecovery.ts";
import {
  cancelBotDeletionWorkInTx,
  cancelWorkItemInTx,
  createWorkItemWithInitialAttemptInTx,
  readWorkAttemptInTx,
} from "../../../src/work/item/workStore.ts";

const originDispatchUnavailable = new ThreadManagementProviderInstanceDisabledError({
  projectId: ProjectId.make("project-follow-up"),
  instanceId: ProviderInstanceId.make("pi"),
});

const asOriginDispatch = (
  dispatch: (
    command: ExecutionServerCommand,
  ) => Effect.Effect<void, ThreadManagementProviderInstanceDisabledError>,
): ThreadManagementService["Service"]["dispatch"] =>
  dispatch as ThreadManagementService["Service"]["dispatch"];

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
  readonly notificationOutcome: string | undefined;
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
      INSERT INTO exodus_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        available_at, created_at, updated_at
      ) VALUES (
        ${`effect-${name}`}, ${`command-${name}`}, ${childThreadId}, 'exodus.native.dispatch',
        ${JSON.stringify({ snapshotId, message: { worker: { attemptId } } })}, 'running', ${t1}, ${t1}, ${t1}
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
      INSERT INTO exodus_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, payload_json, provider_instance_id
      ) VALUES (
        ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', ${input.status}, ${t1},
        ${JSON.stringify({ userMessageId: input.ordinal === 1 ? `worker-prompt-attempt-${input.threadId.slice("thread-".length)}` : "async-answer:continuation-question" })}, 'pi'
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
      INSERT INTO exodus_messages (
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
    const threads = mockWorkThreadCommands({
      dispatch: asOriginDispatch((command) => {
        if (command.type !== "message.dispatch") return Effect.void;
        const messageId = String(command.messageId);
        if (messageId.startsWith("worker-result:") && failConfirmed) {
          failConfirmed = false;
          return Effect.fail(originDispatchUnavailable);
        }
        notices.push({
          messageId,
          text: command.text,
          threadId: command.threadId,
          dispatchMode: command.dispatchMode.type,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          notificationOutcome: command.notification?.outcome,
        });
        return Effect.void;
      }),
    });
    const reconcilerLayer = workReconcilerLayer.pipe(
      Layer.provide(threads),
      Layer.provide(OrchestrationEventStore.layer),
    );
    const confirmed = () =>
      notices.filter((notice) => notice.messageId.startsWith("worker-result:"));
    const waitUntil = (ready: () => boolean, label: string) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 5; attempt++) {
          if (ready()) return;
          yield* TestClock.adjust("1 second");
        }
        if (ready()) return;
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

      yield* sql`
        INSERT INTO exodus_runtime_interactions (runtime_request_id, thread_id, node_id, run_id, kind, status, created_at, resolved_at, payload_json)
        VALUES ('continuation-question', ${worker.childThreadId}, 'continuation-node', ${admissionRunId}, 'user_input', 'resolved', ${t1}, ${t1}, '{}')
      `;
      yield* sql`
        INSERT INTO exodus_command_receipts (command_id, aggregate_kind, aggregate_id, command_type, accepted_at, result_sequence, status, error)
        VALUES ('resume', 'thread', ${worker.childThreadId}, 'runtime-request.respond', ${t1}, 0, 'accepted', NULL)
      `;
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
      // A failed notice remains owed, but must not fail the already committed settlement.
      yield* reconciler.settle(worker.childThreadId);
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
      assert.equal(confirmed()[0]?.notificationOutcome, "completed");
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
      const threads = mockWorkThreadCommands({
        dispatch: asOriginDispatch((command) => {
          if (command.type !== "message.dispatch") return Effect.void;
          notices.push({
            messageId: String(command.messageId),
            text: command.text,
            threadId: command.threadId,
            dispatchMode: command.dispatchMode.type,
            createdBy: command.createdBy,
            creationSource: command.creationSource,
            notificationOutcome: command.notification?.outcome,
          });
          return Effect.void;
        }),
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
          for (let attempt = 0; attempt < 5 && delivered().length < 2; attempt++) {
            yield* TestClock.adjust("1 second");
          }
          assert.deepEqual(
            delivered().map((notice) => notice.text),
            [
              "Native Worker dispatch could not be confirmed. The outcome is unconfirmed. Retry is disabled until reconciliation.",
              `The outcome is confirmed: ${status}.`,
            ],
          );
          assert.deepEqual(
            delivered().map((notice) => notice.notificationOutcome),
            ["unknown", status],
          );
          assert.equal(yield* obligationKind(worker.attemptId), null);
        }).pipe(Effect.provide(reconcilerLayer));
      }
    }).pipe(Effect.provide(databaseLayer)),
);

const workerEffect = (worker: {
  readonly attemptId: WorkAttemptId;
  readonly childThreadId: ThreadId;
  readonly snapshotId: ExecutionSnapshotId;
}): {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly request: ExodusDispatchEffect;
} => ({
  id: `effect-live-${worker.attemptId}`,
  threadId: worker.childThreadId,
  request: {
    type: "exodus.native.dispatch",
    snapshotId: worker.snapshotId,
    create: {
      type: "thread.create",
      projectId: ProjectId.make("project-follow-up"),
      title: "Follow up",
      modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "local/baseline" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "agent",
      creationSource: "server",
    },
    message: {
      type: "message.dispatch",
      messageId: MessageId.make(`prompt-${worker.attemptId}`),
      text: "Do the work",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      worker: { attemptId: worker.attemptId, launchMode: "idle_standalone" },
    },
  },
});

it.effect("opens an authorized standalone Worker with the frozen snapshot in one delivery", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* admitUnknownWorker("single-binding");
    const effect = workerEffect(worker);
    const expectedId = CommandId.make("server:exodus:dispatch:" + effect.id);
    assert.deepEqual(nativeCommandReferences(effect), [
      { commandId: expectedId, messageId: effect.request.message.messageId },
    ]);
    const observed: string[] = [];
    const send = makeBindingSend((message, opening) =>
      Effect.gen(function* () {
        assert.equal(opening?.commandId, expectedId);
        assert.equal(opening?.threadId, worker.childThreadId);
        assert.equal(message.threadId, worker.childThreadId);
        assert.equal(message.messageId, effect.request.message.messageId);
        assert.isFalse("worker" in message);
        assert.equal(yield* DispatchExecutionSnapshot, worker.snapshotId);
        observed.push(message.commandId);
      }),
    );
    yield* Effect.gen(function* () {
      const reconciler = yield* WorkReconciler;
      yield* reconciler.dispatch(effect, false, send);
    }).pipe(
      Effect.provide(
        workReconcilerLayer.pipe(
          Layer.provide(mockWorkThreadCommands({})),
          Layer.provide(OrchestrationEventStore.layer),
        ),
      ),
    );
    assert.deepEqual(observed, [expectedId]);
  }).pipe(Effect.provide(databaseLayer)),
);

it.effect(
  "keeps the origin obligation across a failed dispatch restart before and after the notice is accepted",
  () =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const worker = yield* admitUnknownWorker("live");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TRIGGER block_origin_insert BEFORE INSERT ON exodus_work_origin_confirmations
        BEGIN
          SELECT RAISE(ABORT, 'obligation insert blocked');
        END
      `;
      const notices: OriginNotice[] = [];
      let restarted = false;
      const threads = mockWorkThreadCommands({
        dispatch: asOriginDispatch((command) => {
          if (command.type !== "message.dispatch") return Effect.void;
          const messageId = String(command.messageId);
          if (!messageId.startsWith("worker-unconfirmed:")) {
            return Effect.fail(originDispatchUnavailable);
          }
          // Suspend a second acceptance until the failed acknowledgement is followed
          // by the simulated process restart, regardless of TestClock wake ordering.
          if (!restarted && notices.length > 0) return Effect.never;
          notices.push({
            messageId,
            text: command.text,
            threadId: command.threadId,
            dispatchMode: command.dispatchMode.type,
            createdBy: command.createdBy,
            creationSource: command.creationSource,
            notificationOutcome: command.notification?.outcome,
          });
          return Effect.void;
        }),
      });
      const reconcilerLayer = workReconcilerLayer.pipe(
        Layer.provide(threads),
        Layer.provide(OrchestrationEventStore.layer),
      );
      const blocked = yield* Effect.gen(function* () {
        const reconciler = yield* WorkReconciler;
        return yield* reconciler
          .dispatch(workerEffect(worker), false, () => Effect.fail(originDispatchUnavailable))
          .pipe(Effect.exit);
      }).pipe(Effect.provide(reconcilerLayer));
      assert.equal(blocked._tag, "Failure");
      assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "accepted");
      assert.equal(yield* obligationKind(worker.attemptId), null);
      assert.equal(notices.length, 0);
      yield* sql`DROP TRIGGER block_origin_insert`;
      yield* sql`
        CREATE TRIGGER block_origin_advance BEFORE UPDATE ON exodus_work_origin_confirmations
        WHEN NEW.kind = 'confirmed'
        BEGIN
          SELECT RAISE(ABORT, 'advance blocked');
        END
      `;
      yield* Effect.gen(function* () {
        const reconciler = yield* WorkReconciler;
        const accepted = yield* reconciler
          .dispatch(workerEffect(worker), false, () => Effect.fail(originDispatchUnavailable))
          .pipe(Effect.exit);
        // The native dispatch remains unconfirmed, even though the DB update succeeded.
        assert.equal(accepted._tag, "Failure");
        assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "dispatch_unknown");
        assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
        // The standalone reconciler's startup sweep can deliver the owed notice before the
        // retry tick, so accept either immediate or tick-driven delivery.
        for (let checkpoint = 0; checkpoint < 5 && notices.length === 0; checkpoint++) {
          yield* TestClock.adjust("1 second");
        }
        assert.equal(notices.length, 1);
        assert.equal(notices[0]?.notificationOutcome, "unknown");
        assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
      }).pipe(Effect.provide(reconcilerLayer));
      yield* sql`DROP TRIGGER block_origin_advance`;
      restarted = true;
      yield* Effect.gen(function* () {
        for (let checkpoint = 0; checkpoint < 5; checkpoint++) {
          if ((yield* obligationKind(worker.attemptId)) === "confirmed") break;
          yield* TestClock.adjust("1 second");
        }
        assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
        assert.equal(notices.length, 2);
        assert.isTrue(notices[0]!.messageId.endsWith(worker.attemptId));
        // Reconciliation resubmits the exact same logical notice, not a new message.
        assert.deepEqual(notices[1], notices[0]);
      }).pipe(Effect.provide(reconcilerLayer));
    }).pipe(Effect.provide(databaseLayer)),
);

it.effect(
  "retries a failed origin notice while the app stays open and keeps it when the origin is temporarily unreadable",
  () =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const worker = yield* admitUnknownWorker("retry");
      yield* reconcileWorkOnStartup();
      assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE exodus_execution_bindings SET project_id = 'project-denied'
        WHERE binding_id = ${origin.bindingId}
      `;
      const notices: OriginNotice[] = [];
      let failNext = false;
      const threads = mockWorkThreadCommands({
        dispatch: asOriginDispatch((command) => {
          if (command.type !== "message.dispatch") return Effect.void;
          if (failNext) {
            failNext = false;
            return Effect.fail(originDispatchUnavailable);
          }
          notices.push({
            messageId: String(command.messageId),
            text: command.text,
            threadId: command.threadId,
            dispatchMode: command.dispatchMode.type,
            createdBy: command.createdBy,
            creationSource: command.creationSource,
            notificationOutcome: command.notification?.outcome,
          });
          return Effect.void;
        }),
      });
      const reconcilerLayer = workReconcilerLayer.pipe(
        Layer.provide(threads),
        Layer.provide(OrchestrationEventStore.layer),
      );
      yield* Effect.gen(function* () {
        yield* TestClock.adjust("1 second");
        assert.equal(notices.length, 0);
        assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
        yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${origin.bindingId}`;
        failNext = true;
        yield* TestClock.adjust("1 second");
        assert.equal(notices.length, 0);
        assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
        yield* TestClock.adjust("1 second");
        assert.equal(notices.length, 1);
        assert.equal(
          notices[0]?.text,
          "Native Worker dispatch could not be confirmed. The outcome is unconfirmed. Retry is disabled until reconciliation.",
        );
        assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
      }).pipe(Effect.provide(reconcilerLayer));
    }).pipe(Effect.provide(databaseLayer)),
);

it.effect(
  "sends the confirmed failure after startup recovery rewrites an unconfirmed attempt",
  () =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const worker = yield* admitUnknownWorker("rewritten");
      yield* reconcileWorkOnStartup();
      assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "dispatch_unknown");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE exodus_effect_outbox
        SET status = 'failed', outcome_code = 'failed', last_error = 'worker process exited'
        WHERE effect_id = ${`effect-${"rewritten"}`}
      `;
      yield* reconcileWorkOnStartup();
      const committed = yield* readWorkAttemptInTx(worker.attemptId);
      assert.equal(committed?.phase, "result_committed");
      assert.equal(committed?.terminalOutcome, "failed");
      assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
      const notices: OriginNotice[] = [];
      const threads = mockWorkThreadCommands({
        dispatch: asOriginDispatch((command) => {
          if (command.type !== "message.dispatch") return Effect.void;
          notices.push({
            messageId: String(command.messageId),
            text: command.text,
            threadId: command.threadId,
            dispatchMode: command.dispatchMode.type,
            createdBy: command.createdBy,
            creationSource: command.creationSource,
            notificationOutcome: command.notification?.outcome,
          });
          return Effect.void;
        }),
      });
      yield* Effect.gen(function* () {
        for (let attempt = 0; attempt < 5 && notices.length < 1; attempt++) {
          yield* TestClock.adjust("1 second");
        }
        assert.equal(notices.length, 1);
        assert.equal(notices[0]?.notificationOutcome, "failed");
        assert.equal(notices[0]?.text, "worker process exited. The outcome is confirmed: failed.");
        assert.equal(yield* obligationKind(worker.attemptId), null);
      }).pipe(
        Effect.provide(
          workReconcilerLayer.pipe(
            Layer.provide(threads),
            Layer.provide(OrchestrationEventStore.layer),
          ),
        ),
      );
    }).pipe(Effect.provide(databaseLayer)),
);

it.effect.each(["user", "bot-deletion"] as const)(
  "commits pre-dispatch cancellation and its origin obligation in the same transaction (%s)",
  (owner) =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const sql = yield* SqlClient.SqlClient;
      const worker = yield* admitUnknownWorker("cancel-before-start");
      yield* sql`UPDATE exodus_effect_outbox SET status = 'pending', attempt_count = 0 WHERE thread_id = ${worker.childThreadId}`;
      const cancel =
        owner === "user"
          ? cancelWorkItemInTx({
              workItemId: worker.workItemId,
              expectedVersion: null,
              now: t1,
            }).pipe(Effect.asVoid)
          : cancelBotDeletionWorkInTx(
              botId,
              t1,
              StartupBarriers.cancelUnstartedBotEffectsInTx,
            ).pipe(Effect.asVoid);
      yield* sql`CREATE TRIGGER refuse_origin BEFORE INSERT ON exodus_work_origin_confirmations BEGIN SELECT RAISE(ABORT, 'fixture: reject obligation'); END`;
      const rolledBack = yield* sql.withTransaction(cancel).pipe(Effect.exit);
      assert.equal(rolledBack._tag, "Failure");
      assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "accepted");
      yield* sql`DROP TRIGGER refuse_origin`;
      yield* sql.withTransaction(cancel);
      assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.terminalOutcome, "cancelled");
      assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
    }).pipe(Effect.provide(databaseLayer)),
);

it.effect(
  "recovers a missing persisted origin on reopen, never by rescanning healthy idle ticks",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "worker-origin-reopen-" });
        const filename = path.join(dir, "origin.sqlite");
        const db = () =>
          OrchestrationEventStore.layer.pipe(
            Layer.provideMerge(NodeSqliteClient.layer({ filename })),
          );
        const worker = yield* Effect.gen(function* () {
          yield* seedPlatform;
          const sql = yield* SqlClient.SqlClient;
          const worker = yield* admitUnknownWorker("reopen");
          yield* sql`UPDATE exodus_effect_outbox SET status = 'pending', attempt_count = 0 WHERE thread_id = ${worker.childThreadId}`;
          yield* sql.withTransaction(
            cancelWorkItemInTx({ workItemId: worker.workItemId, expectedVersion: null, now: t1 }),
          );
          assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
          const threads = mockWorkThreadCommands({
            dispatch: asOriginDispatch(() => Effect.fail(originDispatchUnavailable)),
          });
          yield* Effect.gen(function* () {
            yield* TestClock.adjust("2 seconds");
            // An artificial missing row mimics a pre-release completed work item written by an older process.
            yield* sql`DELETE FROM exodus_work_origin_confirmations WHERE attempt_id = ${worker.attemptId}`;
            yield* TestClock.adjust("4 seconds");
            assert.equal(yield* obligationKind(worker.attemptId), null);
          }).pipe(
            Effect.provide(
              workReconcilerLayer.pipe(
                Layer.provide(threads),
                Layer.provide(OrchestrationEventStore.layer),
              ),
            ),
          );
          return worker;
        }).pipe(Effect.provide(db()));
        yield* Effect.gen(function* () {
          const registry = yield* StartupBarriers.StartupBarrierRegistry;
          yield* registry.loadBarriers();
          yield* TestClock.adjust("2 seconds");
          // A host-managed reconciler must neither scan early nor deliver before recovery.
          assert.equal(yield* obligationKind(worker.attemptId), null);
          yield* reconcileWorkOnStartup();
          assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
          yield* registry.markReady;
          yield* TestClock.adjust("2 seconds");
          yield* reconcileWorkOnStartup();
          assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
        }).pipe(
          Effect.provide(
            workReconcilerLayer.pipe(
              Layer.provide(
                mockWorkThreadCommands({
                  dispatch: asOriginDispatch(() => Effect.fail(originDispatchUnavailable)),
                }),
              ),
              Layer.provideMerge(StartupBarriers.layer),
              Layer.provideMerge(db()),
            ),
          ),
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["user", "bot-deletion"] as const)(
  "cancellation rechecks a terminal attempt now eligible for an origin notice (%s)",
  (owner) =>
    Effect.gen(function* () {
      yield* seedPlatform;
      const sql = yield* SqlClient.SqlClient;
      const worker = yield* admitUnknownWorker("late-cancel");
      const received = yield* admitUnknownWorker("late-cancel-already-seen");
      for (const entry of [worker, received]) {
        yield* sql`UPDATE exodus_work_attempts SET phase = 'result_committed', terminal_outcome = 'failed', failure_reason = 'fixture', version = version + 1 WHERE attempt_id = ${entry.attemptId}`;
        yield* sql`UPDATE exodus_work_items SET status = 'waiting', waiting_reason = 'user_decision', version = version + 1 WHERE work_item_id = ${entry.workItemId}`;
      }
      yield* sql`INSERT INTO exodus_work_origin_notice_receipts (attempt_id, delivered_at) VALUES (${received.attemptId},${t1})`;
      if (owner === "user") {
        yield* sql.withTransaction(
          cancelWorkItemInTx({ workItemId: worker.workItemId, expectedVersion: null, now: t1 }),
        );
        yield* sql.withTransaction(
          cancelWorkItemInTx({ workItemId: received.workItemId, expectedVersion: null, now: t1 }),
        );
      } else {
        yield* sql.withTransaction(
          cancelBotDeletionWorkInTx(botId, t1, StartupBarriers.cancelUnstartedBotEffectsInTx),
        );
      }
      assert.equal(yield* obligationKind(worker.attemptId), "confirmed");
      assert.equal(yield* obligationKind(received.attemptId), null);
    }).pipe(Effect.provide(databaseLayer)),
);

it.effect("writes the origin obligation when bot deletion marks a started attempt unknown", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* admitUnknownWorker("deletion");
    yield* cancelBotDeletionWorkInTx(botId, t1, StartupBarriers.cancelUnstartedBotEffectsInTx);
    assert.equal((yield* readWorkAttemptInTx(worker.attemptId))?.phase, "dispatch_unknown");
    assert.equal(yield* obligationKind(worker.attemptId), "unconfirmed");
  }).pipe(Effect.provide(databaseLayer)),
);

it.effect("tells the originating Bot that a cancelled failure is no longer running", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* admitUnknownWorker("cancelled-stale");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
        UPDATE exodus_work_attempts
        SET phase = 'result_committed',
            terminal_outcome = 'failed',
            failure_reason = 'worker process exited',
            version = version + 1
        WHERE attempt_id = ${worker.attemptId}
      `;
    yield* sql`
        UPDATE exodus_work_items
        SET status = 'cancelled', waiting_reason = NULL, version = version + 1
        WHERE work_item_id = ${worker.workItemId}
      `;
    yield* sql`
        INSERT INTO exodus_work_deliveries (
          delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id, kind,
          result_source_id, result_source_revision, published_at, ui_delivered_at, user_viewed_at,
          observed_by_run_id, observed_at, version
        ) VALUES
          (
            'delivery-cancelled-stale-waiting', ${worker.workItemId}, ${worker.attemptId},
            ${origin.conversationId}, ${origin.bindingId}, 'waiting_notice',
            NULL, NULL, ${t1}, NULL, NULL, NULL, NULL, 1
          ),
          (
            'delivery-cancelled-stale-cancelled', ${worker.workItemId}, ${worker.attemptId},
            ${origin.conversationId}, ${origin.bindingId}, 'cancelled_notice',
            NULL, NULL, ${t1}, NULL, NULL, NULL, NULL, 1
          )
      `;
    yield* sql`DELETE FROM exodus_work_origin_confirmations WHERE attempt_id = ${worker.attemptId}`;
    assert.equal(yield* obligationKind(worker.attemptId), null);
    const notices: OriginNotice[] = [];
    const threads = mockWorkThreadCommands({
      dispatch: asOriginDispatch((command) => {
        if (command.type !== "message.dispatch") return Effect.void;
        notices.push({
          messageId: String(command.messageId),
          text: command.text,
          threadId: command.threadId,
          dispatchMode: command.dispatchMode.type,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          notificationOutcome: command.notification?.outcome,
        });
        return Effect.void;
      }),
    });
    yield* Effect.gen(function* () {
      for (let attempt = 0; attempt < 5 && notices.length < 1; attempt++) {
        yield* TestClock.adjust("1 second");
      }
      assert.equal(notices.length, 1);
      assert.equal(notices[0]?.threadId, originThreadId);
      assert.equal(notices[0]?.messageId, `worker-result:${worker.attemptId}`);
      assert.equal(notices[0]?.notificationOutcome, "failed");
      assert.equal(
        notices[0]?.text,
        "The work was cancelled. worker process exited. The outcome is confirmed: failed.",
      );
      assert.equal(yield* obligationKind(worker.attemptId), null);
      for (let cycle = 0; cycle < 4; cycle++) {
        yield* TestClock.adjust("1 second");
      }
      assert.equal(notices.length, 1);
    }).pipe(
      Effect.provide(
        workReconcilerLayer.pipe(
          Layer.provide(threads),
          Layer.provide(OrchestrationEventStore.layer),
        ),
      ),
    );
    const receipts = yield* sql<{ readonly attemptId: string }>`
      SELECT attempt_id AS attemptId FROM exodus_work_origin_notice_receipts
      WHERE attempt_id = ${worker.attemptId}
    `;
    assert.equal(receipts.length, 1);
    yield* reconcileWorkOnStartup();
    yield* Effect.gen(function* () {
      for (let cycle = 0; cycle < 4; cycle++) {
        yield* TestClock.adjust("1 second");
      }
      assert.equal(notices.length, 1);
      assert.equal(notices[0]?.messageId, `worker-result:${worker.attemptId}`);
      assert.equal(yield* obligationKind(worker.attemptId), null);
    }).pipe(
      Effect.provide(
        workReconcilerLayer.pipe(
          Layer.provide(threads),
          Layer.provide(OrchestrationEventStore.layer),
        ),
      ),
    );
  }).pipe(Effect.provide(databaseLayer)),
);

it.effect("does not recreate an origin obligation after the source conversation is gone", () =>
  Effect.gen(function* () {
    yield* seedPlatform;
    const worker = yield* admitUnknownWorker("source-gone");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE exodus_work_attempts
      SET phase = 'result_committed',
          terminal_outcome = 'failed',
          failure_reason = 'worker process exited',
          version = version + 1
      WHERE attempt_id = ${worker.attemptId}
    `;
    yield* sql`
      UPDATE exodus_work_items
      SET status = 'cancelled', waiting_reason = NULL, version = version + 1
      WHERE work_item_id = ${worker.workItemId}
    `;
    yield* sql`DELETE FROM exodus_work_origin_confirmations WHERE attempt_id = ${worker.attemptId}`;
    yield* sql`
      UPDATE exodus_execution_bindings
      SET status = 'invalidated', invalidation_reason = 'cancelled', version = version + 1
      WHERE binding_id = ${origin.bindingId}
    `;
    assert.equal(yield* obligationKind(worker.attemptId), null);
    const notices: OriginNotice[] = [];
    const threads = mockWorkThreadCommands({
      dispatch: asOriginDispatch((command) => {
        if (command.type !== "message.dispatch") return Effect.void;
        notices.push({
          messageId: String(command.messageId),
          text: command.text,
          threadId: command.threadId,
          dispatchMode: command.dispatchMode.type,
          createdBy: command.createdBy,
          creationSource: command.creationSource,
          notificationOutcome: command.notification?.outcome,
        });
        return Effect.void;
      }),
    });
    const reconcilerLayer = workReconcilerLayer.pipe(
      Layer.provide(threads),
      Layer.provide(OrchestrationEventStore.layer),
    );
    yield* Effect.gen(function* () {
      for (let cycle = 0; cycle < 4; cycle++) {
        yield* TestClock.adjust("1 second");
      }
      assert.equal(notices.length, 0);
      assert.equal(yield* obligationKind(worker.attemptId), null);
    }).pipe(Effect.provide(reconcilerLayer));
    const receipts = yield* sql<{ readonly attemptId: string }>`
      SELECT attempt_id AS attemptId FROM exodus_work_origin_notice_receipts
      WHERE attempt_id = ${worker.attemptId}
    `;
    assert.equal(receipts.length, 1);
    yield* reconcileWorkOnStartup();
    yield* Effect.gen(function* () {
      for (let cycle = 0; cycle < 4; cycle++) {
        yield* TestClock.adjust("1 second");
      }
      assert.equal(notices.length, 0);
      assert.equal(yield* obligationKind(worker.attemptId), null);
    }).pipe(Effect.provide(reconcilerLayer));
  }).pipe(Effect.provide(databaseLayer)),
);
