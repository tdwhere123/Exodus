import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationReadScope,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
} from "@exodus/contracts/access";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  DeliveryId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RequestId,
  Revision,
  RoomId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { buildProjectGrantCommandWrite } from "../../../src/access/project-grants/ProjectGrants.ts";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import {
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../../src/execution/binding/executionDispatch.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  freezeExecutionSnapshot,
  readExecutionSnapshot,
  SnapshotPersonaVersions,
} from "../../../src/execution/binding/executionSnapshots.ts";
import { WorkOriginNoticeWrites } from "../../../src/execution/kernel/BindingExecution.ts";
import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import type { ProviderRuntimeEntry } from "../../../src/execution/sessions/ProviderAdapterRegistry.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import {
  flushOwedOriginConfirmations,
  recordUnconfirmedOriginObligationInTx,
} from "../../../src/work/attempt/originConfirmation.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  markAttemptDispatchUnknownInTx,
  readWorkAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { recordTerminalOriginObligationsInTx } from "../../../src/work/item/workTerminalOriginObligation.ts";
import { remoteDiffRef } from "../../../src/work/remote/artifacts/remoteWorkerDiff.ts";
import { readRemoteWorkerDiff } from "../../../src/work/remote/artifacts/remoteWorkerDiffRead.ts";
import {
  admitRemoteStartWorker,
  answerRemoteWorkerAttempt,
  driveRemoteAttempt,
  reconcileRemoteWorkers,
  RemoteDispatchCapability,
  RemoteWorkerPeer,
} from "../../../src/work/remote/remoteWorkerDriver.ts";
import type { RemoteLeaseView } from "../../../src/work/remote/remoteLease.ts";
import { unknownView } from "../../../src/work/remote/remoteLeaseStorage.ts";
import {
  insertBinding,
  insertBot,
  insertConversation,
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
} from "../../access/session/Authorization.testkit.ts";
import { PiProviderCapabilitiesV2 } from "../../testkit/execution/testProviderCapabilities.ts";
import * as Replay from "../../testkit/provider/ProviderReplayHarness.ts";
import * as Registry from "../../testkit/provider/ProviderAdapterRegistry.testkit.ts";

const now = "2026-12-26T00:00:00.000Z";
const botId = BotId.make("remote-wake-bot");
const conversationId = ConversationId.make("remote-wake-main");
const bindingId = BindingId.make("remote-wake-binding");
const threadId = ThreadId.make("remote-wake-thread");
const environmentId = EnvironmentId.make("remote-wake-host");
const projectId = ProjectId.make("remote-wake-project");
const sourceProjectId = ProjectId.make("room-source-project");
const instanceId = ProviderInstanceId.make("pi");
const modelSelection = { instanceId, model: "fixture/model", effort: "off" as const };
const caller = {
  bindingId,
  conversationId,
  botId,
  kind: "bot_main" as const,
  generation: 1,
  projectId: null,
  threadId,
};
const origin = {
  bindingId,
  conversationId,
  messageId: null,
  initiator: { kind: "bot" as const, botId },
  audience: { kind: "bot_private" as const, botId },
};
const noVersions = {
  publicBaselineVersion: null,
  aboutMeVersion: null,
  selfAgreementVersion: null,
  selfHabitsVersion: null,
};
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  continuationKey: "remote-wake-test",
  enabled: true,
  getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("This writer test must not start a provider process"),
} as ProviderRuntimeEntry;

const runtime = (filename: string) => {
  const database = (
    filename === ":memory:" ? Sqlite.layerMemory : Sqlite.layerFromPath(filename)
  ).pipe(Layer.provide(layerSqliteMigrator), Layer.provide(NodeServices.layer));
  const authorization = layerSourceAuthorizationWithFolders(layerNoScratchProjects).pipe(
    Layer.provide(database),
  );
  return Layer.mergeAll(
    database,
    authorization,
    Layer.succeed(SnapshotPersonaVersions, {
      resolveVersionRefs: () => Effect.succeed(noVersions),
    }),
    Replay.layerWithRegistry(
      { name: "remote-origin-wake" },
      Registry.layerFromAdapters([adapter]),
      {
        databaseLayer: database,
        runEffectWorker: false,
      },
    ).pipe(Layer.provide(authorization)),
  ).pipe(Layer.provideMerge(NodeServices.layer));
};

const grantRoomProject = (projectId: ProjectId) =>
  buildProjectGrantCommandWrite({
    command: GrantBotProjectCommand,
    requestId: RequestId.make("grant-source"),
    expectedVersion: null,
    payload: { botId, projectId, reason: "Mount source project" },
  });

const seedOrigin = Effect.fn("RemoteWakeTest.seedOrigin")(function* (
  roomId?: RoomId,
  mountedProject: ProjectId | null = null,
) {
  const writes = yield* InternalCommandWrites;
  yield* writes({
    type: "thread.create",
    commandId: CommandId.make("create-remote-wake-main"),
    threadId,
    projectId: null,
    title: "Remote work Main",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* insertBot(botId);
  if (roomId) {
    const sql = yield* SqlClient.SqlClient;
    const coordinator = BotId.make("remote-coordinator");
    yield* insertBot(coordinator);
    yield* insertConversation(conversationId, "room", null, roomId);
    if (mountedProject) yield* grantRoomProject(mountedProject);
    yield* sql`INSERT INTO exodus_rooms
      (room_id, conversation_id, name, coordinator_bot_id, project_id, revision, created_at, updated_at)
      VALUES (${roomId}, ${conversationId}, 'Room', ${coordinator}, ${mountedProject}, 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_room_members
      (room_id, bot_id, status, revision, joined_at, updated_at)
      VALUES (${roomId}, ${coordinator}, 'active', 1, ${now}, ${now}),
             (${roomId}, ${botId}, 'active', 1, ${now}, ${now})`;
  } else {
    yield* insertConversation(conversationId, "main", botId, null);
  }
  yield* insertBinding({
    bindingId,
    conversationId,
    botId,
    kind: roomId ? "room_member" : "bot_main",
    projectId: mountedProject,
    threadId,
  });
  assert.isTrue(
    yield* freezeExecutionSnapshot({
      snapshotId: ExecutionSnapshotId.make("remote-wake-main-baseline"),
      bindingId,
      bindingGeneration: 1,
      conversationId,
      projectId: mountedProject,
      t3ThreadId: threadId,
      workspaceIdentity: {
        cwdSource: "override",
        cwd: "/fixture",
        trackedRoots: [],
        extraRoots: [],
      },
      modelSelection,
      allowedToolIds: [],
      toolPolicyRevision: Revision.make(1),
      allowedSkillIds: [],
      createdAt: now,
    }),
  );
});

const seedRemote = Effect.fn("RemoteWakeTest.seedRemote")(
  function* (roomId: RoomId | undefined, mountedProject: ProjectId | null = null) {
    yield* seedOrigin(roomId, mountedProject);
    const source = roomId ? { ...origin, audience: { kind: "room" as const, roomId } } : origin;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO exodus_ssh_managed_peers
    (connection_key, alias, hostname, environment_id, enabled, created_at, updated_at)
    VALUES ('wake-peer', 'Wake', 'localhost', ${environmentId}, 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_bot_host_grants
    (bot_id, environment_id, project_id, project_key, capability_ceiling_json, status,
      revision, revoked_at, created_at, updated_at)
    VALUES (${botId}, ${environmentId}, ${projectId}, ${projectId}, '["read","dispatch"]',
      'active', 1, NULL, ${now}, ${now})`;
    const admitted = yield* admitRemoteStartWorker({
      actor: {
        kind: "bot",
        caller: roomId ? { ...caller, kind: "room_member", projectId: mountedProject } : caller,
        runId: RunId.make("origin-run"),
      },
      responsibleBotId: botId,
      origin: source,
      payload: {
        responsibleBotId: botId,
        parentRunId: null,
        projectId: null,
        goal: "Check the remote tree",
        completionCondition: "A conclusion",
        prompt: "Check files",
        origin: source,
        targetEnvironmentId: environmentId,
        remoteProjectId: projectId,
        workspaceStrategy: "project_root",
      },
    });
    if (!("attempt" in admitted.value)) return yield* Effect.die("Remote attempt was not admitted");
    return admitted.value.attempt;
  },
  Effect.provideService(RemoteDispatchCapability, { allows: (id) => id === environmentId }),
);

const seed = seedRemote(undefined);

const lease = (receiptKey: string, kind: "question" | "confirmed"): RemoteLeaseView => ({
  receiptKey,
  phase: kind === "confirmed" ? "completed" : "running",
  reused: false,
  threadId: "receiver-thread",
  bindingId: "receiver-binding",
  runId: "receiver-run",
  workspacePath: "/remote/project",
  remoteProjectId: projectId,
  workspaceStrategy: "project_root",
  resultText: kind === "confirmed" ? "Remote checks passed" : null,
  diffRef: kind === "confirmed" ? remoteDiffRef("receiver-run", "remote patch") : null,
  commitRef: null,
  usage: null,
  returns:
    kind === "question"
      ? [{ returnId: "which-file", kind: "question", audience: "bot", prompt: "Which file?" }]
      : [],
});

const drive = (attempt: Effect.Success<typeof seed>, kind: "question" | "confirmed") =>
  driveRemoteAttempt(attempt.attemptId).pipe(
    Effect.provideService(RemoteDispatchCapability, { allows: (id) => id === environmentId }),
    Effect.provideService(RemoteWorkerPeer, {
      accept: () => Effect.succeed(lease(attempt.dispatchReceiptKey!, kind)),
      status: () => Effect.succeed(lease(attempt.dispatchReceiptKey!, kind)),
      stop: () => Effect.fail("unreachable"),
      inspect: () => Effect.die("Unexpected inspection"),
    }),
  );

const flush = Effect.gen(function* () {
  return yield* flushOwedOriginConfirmations((yield* WorkOriginNoticeWrites).deliver);
});
const read = Effect.gen(function* () {
  return yield* (yield* ProjectionStoreV2).getThreadRecords(threadId, ["messages", "runs"]);
});

const revokeSourceProject = buildProjectGrantCommandWrite({
  command: RevokeBotProjectCommand,
  requestId: RequestId.make("revoke-source"),
  expectedVersion: Revision.make(1),
  payload: { botId, projectId: sourceProjectId, reason: "Revoke source project access" },
});

it.effect.each([
  { phase: "accepted", change: "mount changed" },
  { phase: "dispatch_unknown", change: "mount changed" },
  { phase: "accepted", change: "grant revoked" },
  { phase: "dispatch_unknown", change: "grant revoked" },
] as const)(
  "never sends a new remote accept for a stale Room origin ($phase, $change)",
  ({ phase, change }) =>
    Effect.gen(function* () {
      const attempt = yield* seedRemote(RoomId.make("remote-room"), sourceProjectId);
      const sql = yield* SqlClient.SqlClient;
      if (phase === "dispatch_unknown")
        yield* markAttemptDispatchUnknownInTx({ attemptId: attempt.attemptId, wait: false, now });
      if (change === "grant revoked") {
        yield* revokeSourceProject;
        assert.deepEqual(
          yield* sql`SELECT status FROM exodus_execution_bindings WHERE binding_id = ${bindingId}`,
          [{ status: "invalidated" }],
        );
      } else {
        yield* sql`UPDATE exodus_rooms SET project_id = 'other-project', revision = 2`;
      }
      let probes = 0;
      yield* driveRemoteAttempt(attempt.attemptId).pipe(
        Effect.provideService(RemoteWorkerPeer, {
          accept: () => Effect.die("Unexpected remote accept"),
          status: () => {
            probes++;
            return Effect.succeed(lease(attempt.dispatchReceiptKey!, "confirmed"));
          },
          stop: () => Effect.die("Unexpected stop"),
          inspect: () => Effect.die("Unexpected inspection"),
        }),
      );
      const settled = yield* readWorkAttemptInTx(attempt.attemptId);
      assert.equal(probes, phase === "accepted" ? 0 : 1);
      assert.equal(settled?.terminalOutcome, phase === "accepted" ? "failed" : "completed");
      assert.isUndefined(settled?.remoteRun?.diffArtifact);
      assert.isEmpty(yield* sql`SELECT notice_id FROM exodus_remote_worker_notices`);
      assert.isFalse(yield* flush);
      assert.isEmpty((yield* read).messages);
    }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect("keeps a projectless Room member's remote work when the new mount is denied", () =>
  Effect.gen(function* () {
    const attempt = yield* seedRemote(RoomId.make("remote-room"));
    const sql = yield* SqlClient.SqlClient;
    yield* grantRoomProject(sourceProjectId);
    yield* revokeSourceProject;
    yield* sql`UPDATE exodus_rooms SET project_id = ${sourceProjectId}, revision = 2`;
    yield* drive(attempt, "confirmed");
    const settled = yield* readWorkAttemptInTx(attempt.attemptId);
    assert.equal(settled?.terminalOutcome, "completed");
    assert.equal(settled?.remoteRun?.diffArtifact?.state, "changed");
    assert.equal((yield* read).messages.length, 1);
  }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect("rechecks the Room mount before and after fetching a committed diff for a Bot", () =>
  Effect.gen(function* () {
    const roomId = RoomId.make("remote-room");
    const attempt = yield* seedRemote(roomId, sourceProjectId);
    yield* drive(attempt, "confirmed");
    const sql = yield* SqlClient.SqlClient;
    const reader = { kind: "bot" as const, botId, bindingId, environmentId, projectId };
    const owner = verifyHumanReadPrincipal({
      sessionId: "diff-owner",
      subject: "owner",
      scopes: [AuthOrchestrationReadScope],
    })!;
    let fetches = 0;
    const peer = RemoteWorkerPeer.of({
      accept: () => Effect.die("Unexpected accept"),
      status: () => Effect.die("Unexpected status"),
      stop: () => Effect.die("Unexpected stop"),
      inspect: () =>
        Effect.gen(function* () {
          if (++fetches === 2)
            yield* sql`UPDATE exodus_rooms SET project_id = NULL, revision = 2 WHERE room_id = ${roomId}`;
          return { text: "remote patch" };
        }).pipe(Effect.orDie),
    });
    const botRead = readRemoteWorkerDiff(attempt.attemptId, reader).pipe(
      Effect.provideService(RemoteWorkerPeer, peer),
    );
    const ready = { status: "ready", text: "remote patch" } as const;
    assert.deepEqual(yield* botRead, ready);
    assert.deepEqual(yield* botRead, { status: "denied" });
    assert.deepEqual(yield* botRead, { status: "denied" });
    assert.equal(fetches, 2);
    assert.deepEqual(
      yield* readRemoteWorkerDiff(attempt.attemptId, owner).pipe(
        Effect.provideService(RemoteWorkerPeer, peer),
      ),
      ready,
    );
    assert.equal(fetches, 3);
  }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect("keeps new approvals answerable by the owner after the originating Room unmounts", () =>
  Effect.gen(function* () {
    const attempt = yield* seedRemote(RoomId.make("remote-room"), sourceProjectId);
    const key = attempt.dispatchReceiptKey!;
    const running = { ...lease(key, "question"), returns: [] };
    const approval = {
      returnId: "approve-work",
      kind: "approval",
      audience: "user",
      prompt: "Proceed?",
    } as const;
    const peer = RemoteWorkerPeer.of({
      ...(yield* RemoteWorkerPeer),
      accept: () => Effect.succeed(running),
      status: () => Effect.succeed({ ...running, returns: [approval] }),
      answer: (_, input) => {
        assert.equal(input.returnId, approval.returnId);
        return Effect.succeed({ lease: lease(key, "confirmed"), alreadyResolved: false });
      },
    });
    const reconcile = driveRemoteAttempt(attempt.attemptId).pipe(
      Effect.provideService(RemoteWorkerPeer, peer),
    );
    yield* reconcile;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_rooms SET project_id = NULL, revision = 2`;
    yield* reconcile;
    const pending = yield* readWorkAttemptInTx(attempt.attemptId);
    assert.deepEqual(pending?.remoteRun?.pendingInteractions, [approval]);
    yield* answerRemoteWorkerAttempt({
      workItemId: attempt.workItemId,
      attemptId: attempt.attemptId,
      childThreadId: attempt.childThreadId!,
      runtimeRequestId: RuntimeRequestId.make(approval.returnId),
      response: { kind: "approval", decision: "accept" },
    }).pipe(Effect.provideService(RemoteWorkerPeer, peer));
    const completed = yield* readWorkAttemptInTx(attempt.attemptId);
    assert.equal(completed?.terminalOutcome, "completed");
    assert.isUndefined(completed?.remoteRun?.diffArtifact);
    assert.isEmpty(yield* sql`SELECT notice_id FROM exodus_remote_worker_notices`);
    assert.isEmpty((yield* read).messages);
  }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect("stops an unconfirmed remote dispatch after revocation without retrying acceptance", () =>
  Effect.gen(function* () {
    const attempt = yield* seedRemote(RoomId.make("remote-room"), sourceProjectId);
    yield* markAttemptDispatchUnknownInTx({ attemptId: attempt.attemptId, wait: false, now });
    yield* revokeSourceProject;
    const calls: string[] = [];
    const reconcile = reconcileRemoteWorkers().pipe(
      Effect.provideService(RemoteWorkerPeer, {
        accept: () => Effect.die("Unexpected accept"),
        status: (_, key) => {
          calls.push("status");
          return unknownView(key);
        },
        stop: (_, key) => {
          calls.push("stop");
          assert.equal(key, attempt.dispatchReceiptKey);
          return calls.length === 2 ? Effect.fail("unreachable") : unknownView(key);
        },
        inspect: () => Effect.die("Unexpected inspection"),
      }),
    );
    assert.isTrue(yield* reconcile);
    assert.equal((yield* readWorkAttemptInTx(attempt.attemptId))?.phase, "dispatch_unknown");
    assert.isFalse(yield* reconcile);
    assert.isFalse(yield* reconcile);
    assert.deepEqual(calls, ["status", "stop", "status", "stop"]);
    assert.equal((yield* readWorkAttemptInTx(attempt.attemptId))?.terminalOutcome, "cancelled");
    assert.isEmpty((yield* read).messages);
  }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect("refuses a Room Bot's answer retry after its source project grant is revoked", () =>
  Effect.gen(function* () {
    const attempt = yield* seedRemote(RoomId.make("remote-room"), sourceProjectId);
    yield* drive(attempt, "question");
    let calls = 0;
    const answer = answerRemoteWorkerAttempt({
      workItemId: attempt.workItemId,
      attemptId: attempt.attemptId,
      childThreadId: attempt.childThreadId!,
      runtimeRequestId: RuntimeRequestId.make("which-file"),
      response: { kind: "user_input", answers: { file: "README.md" } },
    }).pipe(
      Effect.provideService(RuntimeRequestActor, "agent"),
      Effect.provideService(RuntimeRequestBotActor, {
        ...caller,
        kind: "room_member",
        projectId: sourceProjectId,
      }),
      Effect.provideService(RemoteWorkerPeer, {
        ...(yield* RemoteWorkerPeer),
        answer: () => {
          calls++;
          return Effect.fail("unreachable");
        },
      }),
      Effect.flip,
    );
    assert.equal((yield* answer)._tag, "configuration_unavailable");
    assert.equal(calls, 1);
    yield* revokeSourceProject;
    assert.equal((yield* answer)._tag, "target_invalidated");
    assert.equal(calls, 1);
  }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect(
  "delivers a remote question and completion through the protected writer exactly once",
  () =>
    Effect.gen(function* () {
      const attempt = yield* seed;
      assert.equal(
        (yield* (yield* SourceAuthorization).authorizeExecution({ threadId })).decision,
        "deny",
      );
      yield* drive(attempt, "question");
      yield* flush;
      let state = yield* read;
      assert.equal(state.messages.length, 1);
      assert.equal(state.messages[0]?.text, "Which file?");
      assert.equal(state.runs.length, 1);
      yield* drive(attempt, "confirmed");
      yield* flush;
      yield* flush;
      state = yield* read;
      assert.equal(state.messages.length, 2);
      assert.equal(state.runs.length, 2);
      assert.include(state.messages[1]!.text, "Remote checks passed");
      for (const message of state.messages) {
        const snapshot = yield* readExecutionSnapshot({
          snapshotId: ExecutionSnapshotId.make(`worker-notice:${message.id}`),
        });
        assert.equal(snapshot?.bindingId, bindingId);
        assert.equal(snapshot?.bindingGeneration, 1);
        assert.equal(snapshot?.t3ThreadId, threadId);
      }
    }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect.each(["unknown", "rejected"] as const)(
  "recovers a local %s dispatch without a child Run through the protected origin writer",
  (kind) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "local-notice-restart-" });
        const filename = `${root}/state.sqlite`;
        const attemptId = WorkAttemptId.make("local-attempt");
        const childThreadId = ThreadId.make("local-worker");
        const childBindingId = BindingId.make("local-binding");
        const noticeId = MessageId.make(
          `${kind === "unknown" ? "worker-unconfirmed" : "worker-result"}:${attemptId}`,
        );
        yield* Effect.gen(function* () {
          yield* seedOrigin();
          yield* insertBinding({
            bindingId: childBindingId,
            conversationId,
            botId,
            kind: "ephemeral_worker",
            projectId: null,
            threadId: childThreadId,
          });
          yield* createWorkItemWithInitialAttemptInTx({
            workItemId: WorkItemId.make("local-work"),
            goal: "Local task",
            completionCondition: "Report a result",
            origin,
            responsibleBotId: botId,
            projectId: null,
            attemptId,
            bindingId: childBindingId,
            childThreadId,
            launchMode: "idle_standalone",
            parentRunId: null,
            delegatedTaskId: null,
            now,
          });
          if (kind === "unknown") {
            yield* markAttemptDispatchUnknownInTx({ attemptId, wait: true, now });
            yield* recordUnconfirmedOriginObligationInTx(attemptId);
          } else {
            yield* recordAttemptTerminalInTx({
              attemptId,
              outcome: "failed",
              result: null,
              failureReason: "Dispatch rejected",
              deliveryId: DeliveryId.make("local-delivery"),
              now,
            });
          }
          const writer = yield* WorkOriginNoticeWrites;
          yield* flushOwedOriginConfirmations((notice, admit) =>
            writer.deliver(notice, admit).pipe(
              Effect.andThen(
                Effect.fail({
                  _tag: "BindingCommandFailed" as const,
                  cause: "Lost writer acknowledgement",
                }),
              ),
            ),
          );
          assert.deepEqual(
            (yield* read).messages.map((m) => m.id),
            [noticeId],
          );
        }).pipe(Effect.provide(runtime(filename)));
        yield* Effect.gen(function* () {
          yield* recordTerminalOriginObligationsInTx("repair-on-startup");
          assert.isFalse(yield* flush);
          assert.isFalse(yield* flush);
          const state = yield* read;
          assert.deepEqual(
            state.messages.map((m) => m.id),
            [noticeId],
          );
          assert.lengthOf(state.runs, 1);
          const snapshot = yield* readExecutionSnapshot({ runId: state.runs[0]!.id });
          assert.equal(snapshot?.bindingId, bindingId);
          assert.equal(snapshot?.t3ThreadId, threadId);
          const sql = yield* SqlClient.SqlClient;
          const receipts =
            yield* sql`SELECT attempt_id FROM exodus_work_origin_notice_receipts WHERE attempt_id = ${attemptId}`;
          assert.lengthOf(receipts, kind === "unknown" ? 0 : 1);
        }).pipe(Effect.provide(runtime(filename)));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["question", "confirmed"] as const)(
  "reopens SQLite after a lost %s acknowledgement and replays the same writer receipt",
  (kind) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "remote-wake-restart-" });
        const filename = `${root}/state.sqlite`;
        const messageId = yield* Effect.gen(function* () {
          const attempt = yield* seed;
          const writes = yield* WorkOriginNoticeWrites;
          yield* drive(attempt, kind).pipe(
            Effect.provideService(WorkOriginNoticeWrites, {
              deliver: (notice, admit) =>
                writes.deliver(notice, admit).pipe(
                  Effect.andThen(
                    Effect.fail({
                      _tag: "BindingCommandFailed" as const,
                      cause: "Lost writer acknowledgement",
                    }),
                  ),
                ),
            }),
          );
          const state = yield* read;
          assert.equal(state.runs.length, 1);
          return state.messages[0]!.id;
        }).pipe(Effect.provide(runtime(filename)));
        yield* Effect.gen(function* () {
          yield* flush;
          yield* flush;
          const state = yield* read;
          assert.equal(state.messages.length, 1);
          assert.equal(state.messages[0]?.id, messageId);
          assert.equal(state.runs.length, 1);
          const sql = yield* SqlClient.SqlClient;
          const [notice] = yield* sql<{ delivered: string | null }>`
        SELECT delivered_at AS delivered FROM exodus_remote_worker_notices WHERE notice_id = ${messageId}`;
          assert.isString(notice?.delivered);
        }).pipe(Effect.provide(runtime(filename)));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("returns to the original valid binding after Main switches to a newer segment", () =>
  Effect.gen(function* () {
    const attempt = yield* seed;
    const nextThreadId = ThreadId.make("remote-wake-next-thread");
    const nextBindingId = BindingId.make("remote-wake-next-binding");
    yield* (yield* InternalCommandWrites)({
      type: "thread.create",
      commandId: CommandId.make("create-next-main"),
      threadId: nextThreadId,
      projectId: null,
      title: "New Main segment",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* insertBinding({
      bindingId: nextBindingId,
      conversationId,
      botId,
      kind: "bot_main",
      generation: 2,
      projectId: null,
      threadId: nextThreadId,
    });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO exodus_current_bindings
      (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
      VALUES (${nextBindingId}, ${conversationId}, ${botId}, 'bot_main', 1, ${now})`;
    yield* drive(attempt, "confirmed");
    assert.equal((yield* read).messages.length, 1);
    const next = yield* (yield* ProjectionStoreV2).getThreadRecords(nextThreadId, [
      "messages",
      "runs",
    ]);
    assert.equal(next.messages.length, 0);
    assert.equal(next.runs.length, 0);
  }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect("queues the remote completion during a user stop and resumes it once", () =>
  Effect.gen(function* () {
    const attempt = yield* seed;
    const writes = yield* InternalCommandWrites;
    yield* drive(attempt, "question");
    yield* writes({
      type: "thread.stop",
      commandId: CommandId.make("pause-remote-wake"),
      threadId,
      stopDelegatedTasks: false,
    });
    const paused = yield* read;
    assert.isNotNull(paused.thread.queuePause?.hold);
    yield* drive(attempt, "confirmed");
    yield* flush;
    const queued = yield* read;
    const resultId = MessageId.make(`worker-result:${attempt.attemptId}`);
    const resultRuns = queued.runs.filter((run) => run.userMessageId === resultId);
    assert.equal(resultRuns.length, 1);
    assert.equal(resultRuns[0]?.status, "queued");
    assert.deepEqual(queued.thread.queuePause, paused.thread.queuePause);
    yield* writes({
      type: "queue.resume",
      commandId: CommandId.make("resume-remote-wake"),
      threadId,
      expectedPauseVersion: queued.thread.queuePause!.version,
    });
    yield* flush;
    const resumed = yield* read;
    assert.isNull(resumed.thread.queuePause?.hold);
    assert.equal(resumed.runs.filter((run) => run.userMessageId === resultId).length, 1);
  }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect(
  "refuses a grant revision changed after preparing the snapshot and before committing its Run",
  () =>
    Effect.gen(function* () {
      const attempt = yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const writes = yield* WorkOriginNoticeWrites;
      let admissions = 0;
      yield* drive(attempt, "confirmed").pipe(
        Effect.provideService(WorkOriginNoticeWrites, {
          deliver: (notice, admit) =>
            writes.deliver(
              notice,
              Effect.gen(function* () {
                admissions += 1;
                if (admit === undefined) return yield* Effect.die("Expected trusted admission");
                const snapshotId = yield* admit;
                if (admissions === 1)
                  yield* sql`UPDATE exodus_bot_host_grants SET revision = 2`.pipe(
                    Effect.mapError(() => "Grant update failed"),
                  );
                return snapshotId;
              }),
            ),
        }),
      );
      assert.equal(admissions, 2);
      const state = yield* read;
      assert.equal(state.messages.length, 0);
      assert.equal(state.runs.length, 0);
      const [notice] = yield* sql<{
        delivered: string | null;
      }>`SELECT delivered_at AS delivered FROM exodus_remote_worker_notices`;
      assert.isNull(notice?.delivered);
    }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect.each([
  "grant revision",
  "current attempt",
  "invalid binding",
  "archived thread",
  "binding generation",
  "Room membership",
  "Room project",
] as const)(
  "refuses a stale remote notice after changing the %s before writer admission",
  (fence) =>
    Effect.gen(function* () {
      const attempt = yield* seedRemote(
        fence.startsWith("Room ") ? RoomId.make("remote-room") : undefined,
        fence === "Room project" ? sourceProjectId : null,
      );
      const sql = yield* SqlClient.SqlClient;
      const writes = yield* WorkOriginNoticeWrites;
      yield* drive(attempt, "confirmed").pipe(
        Effect.provideService(WorkOriginNoticeWrites, {
          deliver: (notice, admit) =>
            Effect.gen(function* () {
              if (fence === "grant revision")
                yield* sql`UPDATE exodus_bot_host_grants SET revision = 2`;
              if (fence === "current attempt")
                yield* sql`UPDATE exodus_work_items SET current_attempt_id = NULL`;
              if (fence === "invalid binding")
                yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated' WHERE binding_id = ${bindingId}`;
              if (fence === "archived thread")
                yield* sql`UPDATE exodus_threads SET payload_json = json_set(payload_json, '$.archivedAt', ${now}) WHERE thread_id = ${threadId}`;
              if (fence === "binding generation")
                yield* sql`UPDATE exodus_execution_bindings SET generation = 2 WHERE binding_id = ${bindingId}`;
              if (fence === "Room membership")
                yield* sql`UPDATE exodus_room_members SET status = 'removed', revision = 2, removed_at = ${now} WHERE bot_id = ${botId}`;
              if (fence === "Room project")
                yield* sql`UPDATE exodus_rooms SET project_id = 'new-mount', revision = 2`;
              return yield* writes.deliver(notice, admit);
            }),
        }),
      );
      if (fence.startsWith("Room ")) {
        assert.deepEqual(
          yield* sql`SELECT revision FROM exodus_room_members WHERE bot_id = ${botId} AND revision = 2
          UNION SELECT revision FROM exodus_rooms WHERE revision = 2`,
          [{ revision: 2 }],
        );
        assert.equal((yield* read).messages.length, 0);
        assert.isFalse(yield* flush);
      }
      const state = yield* read;
      assert.equal(state.messages.length, 0);
      assert.equal(state.runs.length, 0);
      const [notice] = yield* sql<{
        delivered: string | null;
      }>`SELECT delivered_at AS delivered FROM exodus_remote_worker_notices`;
      assert.isNull(notice?.delivered);
    }).pipe(Effect.provide(runtime(":memory:"))),
);

it.effect(
  "refuses ordinary command notices without the trusted admission even with server role fields",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const writes = yield* WorkOriginNoticeWrites;
      const result = yield* writes
        .deliver({
          commandId: CommandId.make("forged-wake"),
          threadId,
          messageId: MessageId.make("forged-wake"),
          text: "Forged completion",
          notification: { source: { kind: "command" }, outcome: "completed", summary: "Forged" },
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
      assert.equal((yield* read).runs.length, 0);
    }).pipe(Effect.provide(runtime(":memory:"))),
);
