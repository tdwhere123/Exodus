import { assert, it } from "@effect/vitest";
import {
  BindingId,
  BotId,
  ConversationId,
  EnvironmentId,
  ObservationDeliveryId,
  ProjectId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { layer as botHostGrantLayer } from "../../../src/access/project-grants/BotHostGrants.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  acceptRemoteWorkerLease,
  finishRemoteWorkerLease,
  inspectRemoteWorkspace,
  readRemoteWorkerLease,
  stopRemoteWorkerLease,
} from "../../../src/work/remote/remoteLease.ts";
import {
  admitRemoteStartWorker,
  decideHostGrant,
  driveRemoteAttempt,
  readRemoteWorkspace,
  RemoteWorkerPeer,
  setForkRemoteFocus,
  type RemoteWorkerPeerShape,
} from "../../../src/work/remote/remoteWorkerDriver.ts";

const t1 = "2026-12-05T00:00:00.000Z";
const botId = BotId.make("bot-remote");
const environmentId = EnvironmentId.make("remote-host");
const projectId = ProjectId.make("remote-project");
const origin = {
  conversationId: ConversationId.make("conv-main"),
  bindingId: BindingId.make("bind-main"),
  messageId: null,
  initiator: { kind: "bot" as const, botId },
  audience: { kind: "bot_private" as const, botId },
};

const caller = {
  bindingId: origin.bindingId,
  conversationId: origin.conversationId,
  botId,
  kind: "bot_main" as const,
  generation: 1 as const,
  projectId: null,
  threadId: ThreadId.make("thread-main"),
};

const payload = {
  responsibleBotId: botId,
  parentRunId: null,
  projectId: null,
  goal: "Summarize the remote tree",
  completionCondition: "A written conclusion",
  prompt: "Look at the remote workspace.",
  origin,
  targetEnvironmentId: environmentId,
  remoteProjectId: projectId,
  workspaceStrategy: "worktree" as const,
};

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES (${botId}, 'Remote', 'sage', 'active', 1, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      (${origin.conversationId}, 'main', ${botId}, NULL, 1, ${t1}, ${t1}),
      ('conv-fork', 'fork', ${botId}, NULL, 1, ${t1}, ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES
      (${origin.bindingId}, ${origin.conversationId}, ${botId}, 'bot_main', 1, NULL, '/local',
       ${caller.threadId}, 'valid', 1, ${t1}, ${t1}),
      ('bind-fork', 'conv-fork', ${botId}, 'bot_fork', 1, NULL, '/fork', 'thread-fork',
       'valid', 1, ${t1}, ${t1})
  `;
});

const registerHost = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_ssh_managed_peers (
      connection_key, alias, hostname, environment_id, enabled, created_at, updated_at
    ) VALUES ('ssh-remote', 'remote', 'remote.example', ${environmentId}, 1, ${t1}, ${t1})
  `;
});

const grantHost = (project: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_bot_host_grants (
        bot_id, environment_id, project_id, project_key, capability_ceiling_json, status,
        revision, revoked_at, created_at, updated_at
      ) VALUES (
        ${botId}, ${environmentId}, ${project}, ${project ?? ""}, '["read","dispatch"]', 'active',
        1, NULL, ${t1}, ${t1}
      )
    `;
  });

it.effect("places, reconciles, and stops a remote worker without a second run", () =>
  Effect.gen(function* () {
    yield* seed;
    const unregistered = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-1") },
      payload,
      origin,
      responsibleBotId: botId,
    }).pipe(Effect.result);
    assert.isTrue(unregistered._tag === "Failure");

    yield* registerHost;
    const pending = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-1") },
      payload,
      origin,
      responsibleBotId: botId,
    });
    assert.equal(pending.value.kind, "host_grant_pending");
    if (pending.value.kind !== "host_grant_pending") return;
    const requestId = pending.value.request.requestId;

    const remoteFile = `/tmp/exodus-be13-remote-${process.pid}-place.sqlite`;
    const remoteLayer = NodeSqliteClient.layer({ filename: remoteFile });
    const runRemote = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      effect.pipe(Effect.provide(remoteLayer));
    yield* runRemote(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations();
      }),
    );
    let acceptFailures = 1;
    const peer: RemoteWorkerPeerShape = {
      accept: (_environmentId, input) =>
        acceptFailures > 0
          ? Effect.sync(() => {
              acceptFailures -= 1;
            }).pipe(Effect.flatMap(() => Effect.fail("unreachable" as const)))
          : runRemote(acceptRemoteWorkerLease(input, t1)).pipe(
              Effect.mapError(() => "unreachable" as const),
            ),
      status: (_environmentId, receiptKey) =>
        runRemote(readRemoteWorkerLease(receiptKey)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
      stop: (_environmentId, receiptKey) =>
        runRemote(stopRemoteWorkerLease(receiptKey, t1)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
      inspect: (_environmentId, input) =>
        runRemote(inspectRemoteWorkspace(input)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
    };
    const withPeer = <A, E>(effect: Effect.Effect<A, E, RemoteWorkerPeer | SqlClient.SqlClient>) =>
      effect.pipe(Effect.provideService(RemoteWorkerPeer, peer));

    const approved = yield* decideHostGrant({ requestId, decision: "approve" }).pipe(
      Effect.provide(botHostGrantLayer),
    );
    assert.notEqual(approved.attemptId, null);
    const attemptId = approved.attemptId!;
    const sql = yield* SqlClient.SqlClient;
    const [receiptRow] = yield* sql<{ readonly dispatch_receipt_key: string }>`
      SELECT dispatch_receipt_key FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
    `;
    const receiptKey = receiptRow?.dispatch_receipt_key;
    assert.equal(receiptKey, `remote-worker:${attemptId}`);

    yield* withPeer(driveRemoteAttempt(attemptId));
    const unknown = yield* sql<{ readonly phase: string; readonly dispatch_receipt_key: string }>`
      SELECT phase, dispatch_receipt_key FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
    `;
    assert.equal(unknown[0]?.phase, "dispatch_unknown");
    assert.equal(unknown[0]?.dispatch_receipt_key, receiptKey);
    const remoteCount = yield* runRemote(
      Effect.gen(function* () {
        const remoteSql = yield* SqlClient.SqlClient;
        const [row] = yield* remoteSql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_remote_worker_leases
      `;
        return row?.count ?? 0;
      }),
    );
    assert.equal(remoteCount, 0);

    yield* withPeer(driveRemoteAttempt(attemptId));
    const running = yield* sql<{ readonly phase: string }>`
      SELECT phase FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
    `;
    assert.equal(running[0]?.phase, "result_pending");
    const again = yield* runRemote(
      acceptRemoteWorkerLease(
        {
          receiptKey: receiptKey!,
          workspaceStrategy: "worktree",
          projectId,
          prompt: payload.goal,
          completionWake: "origin",
        },
        t1,
      ),
    );
    assert.equal(again.reused, true);

    yield* runRemote(
      finishRemoteWorkerLease({
        receiptKey: receiptKey!,
        phase: "completed",
        resultText: "Remote conclusion",
        diffRef: "diff:1",
        commitRef: "abc123",
        usage: { inputTokens: null, outputTokens: null, costUnits: null },
        returns: [
          { returnId: "question-1", kind: "question", audience: "bot", prompt: "Which file?" },
        ],
        now: t1,
      }),
    );
    yield* withPeer(driveRemoteAttempt(attemptId));
    const done = yield* sql<{
      readonly phase: string;
      readonly terminal_outcome: string | null;
      readonly input_tokens: number | null;
      readonly token_state: string;
    }>`
      SELECT attempt.phase, attempt.terminal_outcome, ledger.input_tokens, ledger.token_state
      FROM exodus_work_attempts attempt
      JOIN exodus_usage_cost_ledger ledger ON ledger.attempt_id = attempt.attempt_id
      WHERE attempt.attempt_id = ${attemptId}
    `;
    assert.equal(done[0]?.phase, "result_committed");
    assert.equal(done[0]?.terminal_outcome, "completed");
    assert.equal(done[0]?.input_tokens, null);
    assert.equal(done[0]?.token_state, "unknown");
    const [confirmation] = yield* sql<{ readonly attempt_id: string }>`
      SELECT attempt_id FROM exodus_work_origin_confirmations WHERE attempt_id = ${attemptId}
    `;
    assert.equal(confirmation?.attempt_id, attemptId);
    const [question] = yield* sql<{ readonly audience: string }>`
      SELECT audience FROM exodus_remote_worker_returns WHERE return_id = 'question-1'
    `;
    assert.equal(question?.audience, "bot");
    const attempts = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM exodus_work_attempts WHERE dispatch_receipt_key = ${receiptKey}
    `;
    assert.equal(attempts[0]?.count, 1);

    yield* withPeer(driveRemoteAttempt(attemptId));
    const stillOne = yield* runRemote(
      Effect.gen(function* () {
        const remoteSql = yield* SqlClient.SqlClient;
        const [row] = yield* remoteSql<{ readonly count: number }>`
        SELECT count(*) AS count FROM exodus_remote_worker_leases
      `;
        return row?.count ?? 0;
      }),
    );
    assert.equal(stillOne, 1);

    const stopped = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-2") },
      payload: { ...payload, goal: "Stop me" },
      origin,
      responsibleBotId: botId,
    });
    assert.equal("attempt" in stopped.value, true);
    if (!("attempt" in stopped.value)) return;
    yield* withPeer(driveRemoteAttempt(stopped.value.attempt.attemptId));
    yield* sql`
      UPDATE exodus_bot_host_grants SET status = 'revoked', revoked_at = ${t1}, revision = 2
      WHERE bot_id = ${botId}
    `;
    yield* withPeer(driveRemoteAttempt(stopped.value.attempt.attemptId));
    const cancelled = yield* sql<{ readonly terminal_outcome: string | null }>`
      SELECT terminal_outcome FROM exodus_work_attempts
      WHERE attempt_id = ${stopped.value.attempt.attemptId}
    `;
    assert.equal(cancelled[0]?.terminal_outcome, "cancelled");

    const blocked = yield* admitRemoteStartWorker({
      actor: { kind: "bot", caller, runId: RunId.make("run-3") },
      payload,
      origin,
      responsibleBotId: botId,
    });
    assert.equal(blocked.value.kind, "host_grant_pending");

    const readDenied = yield* withPeer(
      readRemoteWorkspace({
        botId,
        environmentId,
        projectId,
        kind: "git_status",
        path: null,
        port: null,
      }),
    ).pipe(Effect.result);
    assert.equal(readDenied._tag, "Failure");

    yield* sql`
      UPDATE exodus_bot_host_grants
      SET status = 'active', revoked_at = NULL, revision = 3
      WHERE bot_id = ${botId}
    `;
    const read = yield* withPeer(
      readRemoteWorkspace({
        botId,
        environmentId,
        projectId,
        kind: "git_status",
        path: null,
        port: 4317,
      }),
    );
    assert.match(read.text, /remote-worker_/);

    const focus = yield* setForkRemoteFocus({
      bindingId: BindingId.make("bind-fork"),
      defaultTargetEnvironmentId: environmentId,
      defaultRemoteProjectId: projectId,
    });
    assert.equal(focus.focus?.defaultTargetEnvironmentId, environmentId);
    const focused = yield* admitRemoteStartWorker({
      actor: {
        kind: "bot",
        caller: {
          ...caller,
          kind: "bot_fork",
          bindingId: BindingId.make("bind-fork"),
          conversationId: ConversationId.make("conv-fork"),
          threadId: ThreadId.make("thread-fork"),
        },
        runId: RunId.make("run-4"),
      },
      payload: {
        ...payload,
        targetEnvironmentId: undefined,
        origin: {
          ...origin,
          bindingId: BindingId.make("bind-fork"),
          conversationId: ConversationId.make("conv-fork"),
        },
      },
      origin: {
        ...origin,
        bindingId: BindingId.make("bind-fork"),
        conversationId: ConversationId.make("conv-fork"),
      },
      responsibleBotId: botId,
    });
    if (!("attempt" in focused.value)) return yield* Effect.die("fork focus did not dispatch");
    assert.equal(focused.value.attempt.targetEnvironmentId, environmentId);
    assert.equal(focused.value.attempt.completionWake, "origin");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps an automation remote worker from waking Main", () =>
  Effect.gen(function* () {
    yield* seed;
    yield* registerHost;
    yield* grantHost(projectId);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, status, version, created_at, updated_at
      ) VALUES (
        'sub-remote', 'webhook', 'hook:remote', 'user:remote', 'all', 'user_private', 'user',
        'active', 1, ${t1}, ${t1}
      )
    `;
    yield* sql`
      INSERT INTO exodus_observation_rules (
        rule_id, subscription_id, executor_kind, responsible_bot_id, creator_kind, action_json,
        status, version, created_at, updated_at
      ) VALUES (
        'rule-remote', 'sub-remote', 'bot_worker', ${botId}, 'user',
        ${JSON.stringify({
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Remote report",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId },
        })},
        'active', 1, ${t1}, ${t1}
      )
    `;
    yield* sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
        event_ids_json, source_refs_json, status, created_at, updated_at
      ) VALUES (
        'del-remote', 'sub-remote', 'rule-remote', 1, 'worker_execution', 'del-remote',
        '[]', '[]', 'admitted', ${t1}, ${t1}
      )
    `;
    const deliveryId = ObservationDeliveryId.make("del-remote");
    const automationOrigin = {
      conversationId: null,
      bindingId: null,
      messageId: null,
      initiator: { kind: "automation" as const, deliveryId },
      audience: { kind: "bot_private" as const, botId },
    };
    const admitted = yield* admitRemoteStartWorker({
      actor: { kind: "automation", deliveryId, authorize: () => Effect.die("unused") },
      payload: { ...payload, origin: automationOrigin },
      origin: automationOrigin,
      responsibleBotId: botId,
    });
    if (!("attempt" in admitted.value)) return yield* Effect.die("automation was not admitted");
    assert.equal(admitted.value.attempt.completionWake, "never");
    const remoteFile = `/tmp/exodus-be13-remote-${process.pid}-auto.sqlite`;
    const remoteLayer = NodeSqliteClient.layer({ filename: remoteFile });
    const runRemote = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      effect.pipe(Effect.provide(remoteLayer));
    yield* runRemote(
      Effect.gen(function* () {
        const opened = yield* SqlClient.SqlClient;
        yield* opened`PRAGMA foreign_keys = ON`;
        yield* runMigrations();
      }),
    );
    const receiptKey = admitted.value.attempt.dispatchReceiptKey;
    if (receiptKey === null || receiptKey === undefined)
      return yield* Effect.die("missing receipt");
    const peer: RemoteWorkerPeerShape = {
      accept: (_environmentId, input) =>
        runRemote(acceptRemoteWorkerLease(input, t1)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
      status: (_environmentId, key) =>
        runRemote(readRemoteWorkerLease(key)).pipe(Effect.mapError(() => "unreachable" as const)),
      stop: (_environmentId, key) =>
        runRemote(stopRemoteWorkerLease(key, t1)).pipe(
          Effect.mapError(() => "unreachable" as const),
        ),
      inspect: () => Effect.succeed({ text: "" }),
    };
    yield* driveRemoteAttempt(admitted.value.attempt.attemptId).pipe(
      Effect.provideService(RemoteWorkerPeer, peer),
    );
    yield* runRemote(
      finishRemoteWorkerLease({
        receiptKey,
        phase: "completed",
        resultText: "Quiet conclusion",
        diffRef: null,
        commitRef: null,
        usage: { inputTokens: 3, outputTokens: 4, costUnits: null },
        returns: [],
        now: t1,
      }),
    );
    yield* driveRemoteAttempt(admitted.value.attempt.attemptId).pipe(
      Effect.provideService(RemoteWorkerPeer, peer),
    );
    const [confirmation] = yield* sql<{ readonly attempt_id: string }>`
      SELECT attempt_id FROM exodus_work_origin_confirmations
      WHERE attempt_id = ${admitted.value.attempt.attemptId}
    `;
    assert.equal(confirmation, undefined);
    const [usage] = yield* sql<{
      readonly input_tokens: number | null;
      readonly cost_state: string;
    }>`
      SELECT input_tokens, cost_state FROM exodus_usage_cost_ledger
      WHERE attempt_id = ${admitted.value.attempt.attemptId}
    `;
    assert.equal(usage?.input_tokens, 3);
    assert.equal(usage?.cost_state, "unknown");
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
