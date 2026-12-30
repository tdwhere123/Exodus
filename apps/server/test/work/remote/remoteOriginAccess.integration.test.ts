import { assert, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, RevokeBotProjectCommand } from "@exodus/contracts/access";
import { RequestId, Revision, RoomId, RuntimeRequestId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { buildProjectGrantCommandWrite } from "../../../src/access/project-grants/ProjectGrants.ts";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import {
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../../src/execution/binding/executionDispatch.ts";
import {
  markAttemptDispatchUnknownInTx,
  readWorkAttemptInTx,
} from "../../../src/work/item/workStore.ts";
import { readRemoteWorkerDiff } from "../../../src/work/remote/artifacts/remoteWorkerDiffRead.ts";
import {
  answerRemoteWorkerAttempt,
  driveRemoteAttempt,
  reconcileRemoteWorkers,
  RemoteWorkerPeer,
} from "../../../src/work/remote/remoteWorkerDriver.ts";
import { unknownView } from "../../../src/work/remote/remoteLeaseStorage.ts";
import {
  now,
  botId,
  bindingId,
  environmentId,
  projectId,
  sourceProjectId,
  caller,
  runtime,
  grantRoomProject,
  seedRemote,
  seed,
  lease,
  drive,
  flush,
  read,
} from "./remoteOrigin.testkit.ts";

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

it.effect("drops a new remote question when Host access is revoked during the status call", () =>
  Effect.gen(function* () {
    const attempt = yield* seed;
    const sql = yield* SqlClient.SqlClient;
    const question = lease(attempt.dispatchReceiptKey!, "question");
    const reconcile = driveRemoteAttempt(attempt.attemptId).pipe(
      Effect.provideService(RemoteWorkerPeer, {
        ...(yield* RemoteWorkerPeer),
        accept: () => Effect.succeed({ ...question, returns: [] }),
        status: () =>
          sql`UPDATE exodus_bot_host_grants SET status = 'revoked', revision = 2, revoked_at = ${now}
              WHERE bot_id = ${botId} AND environment_id = ${environmentId}`.pipe(
            Effect.orDie,
            Effect.as(question),
          ),
      }),
    );
    yield* reconcile;
    yield* reconcile;
    const pending = yield* readWorkAttemptInTx(attempt.attemptId);
    assert.equal(pending?.phase, "result_pending");
    assert.isUndefined(pending?.remoteRun?.pendingInteractions);
    assert.deepEqual(yield* sql`SELECT status FROM exodus_bot_host_grants`, [
      { status: "revoked" },
    ]);
    assert.isEmpty(yield* sql`SELECT return_id FROM exodus_remote_worker_returns`);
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
