// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the pinned local Pi fixture.
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import {
  ApproveProjectGrantRequestCommand,
  ApproveProjectGrantRequestResult,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import { CommandId, ProjectId, RequestId } from "@exodus/contracts/protocol/identity";
import {
  StartWorkerResult,
  WorkProjectGrantPending,
  type StartWorkerPayload,
} from "@exodus/contracts/work";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { makeWorkLocationCommands } from "../../../src/conversation/location/workLocationCommands.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { runDaemonWithOptions } from "../../../src/execution/effects/EffectWorker.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import {
  readWorkAttemptByChildThreadInTx,
  readWorkAttemptInTx,
} from "../../../src/work/item/workStore.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import {
  grantProject,
  operatorPrincipal,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { declaredMainTools } from "../model/installedMainTools.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { productionPiLayer } from "./executionRuntime.testkit.ts";
import { waitForExodusCommit } from "./waitForExodusCommit.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const decodeWorkerResult = Schema.decodeUnknownEffect(StartWorkerResult);
const decodeGrantPending = Schema.decodeUnknownEffect(WorkProjectGrantPending);
const decodeGrantApproval = Schema.decodeUnknownEffect(ApproveProjectGrantRequestResult);
const denied = { kind: "error", error: { _tag: "permission_denied" } } as const;
const historyTool = "mcp__exodus__exodus_history_search";
const startWorkerTool = "mcp__exodus__exodus_start_worker";
const projectReadTool = "mcp__exodus__exodus_project_read";
const workerForbiddenMainTools = [
  historyTool,
  startWorkerTool,
  "mcp__exodus__update_self_agreement",
  "mcp__exodus__update_self_habits",
  "mcp__exodus__pull_request_create",
] as const;

const makeWorkerHarness = Effect.fn("WorkerLocationTest.harness")(function* (replies: string[]) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const pi = yield* makePiTestHarness({
    replies: [
      {
        chunks: [{ text: "Parent finished." }],
        beforeReply: () => {
          entered.resolve();
          return release.promise;
        },
      },
      ...replies.map((text) => ({ chunks: [{ text }] })),
    ],
  });
  yield* Effect.addFinalizer(() => Effect.sync(release.resolve));
  yield* pi.instance.snapshot.refresh;
  return { pi, entered, release };
});

const startLockedMain = Effect.fn("WorkerLocationTest.startLockedMain")(function* (
  pi: Effect.Success<ReturnType<typeof makePiTestHarness>>,
  entered: Promise<void>,
  grants: ReadonlyArray<{ projectId: ProjectId; cwd: string; access: "work" | "read" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const work = yield* WorkService;
  const main = yield* MainService;
  const { bot, mainConversation } = yield* (yield* BotService).createBot({
    name: "Locked Worker Origin",
    identityColor: "sage",
    defaultModel: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
  });
  const projects = yield* ProjectService;
  for (const { projectId, cwd, access } of grants) {
    yield* projects.create({
      projectId,
      workspaceRoot: cwd,
      title: projectId,
      commandId: CommandId.make("create-" + projectId),
    });
    expect(
      (yield* grantProject("grant-" + projectId, { botId: bot.botId, projectId, access })).outcome
        .kind,
    ).toBe("success");
  }
  yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
  const { result } = yield* main.send({
    requestId: RequestId.make("tiered-worker-parent"),
    botId: bot.botId,
    text: "Delegate project Workers within tool ceilings",
  });
  yield* Effect.promise(() => entered).pipe(Effect.timeout("15 seconds"));
  const caller = yield* (yield* SourceAuthorization).readLiveCallerByThread(result.threadId);
  assert(caller);
  const parent = (yield* (yield* ProjectionStoreV2).getThreadProjection(result.threadId)).runs[0];
  assert(parent);
  const [binding] = yield* sql<{ version: number }>`SELECT version
        FROM exodus_execution_bindings WHERE binding_id = ${caller.bindingId}`;
  assert(binding);
  const conversationId = mainConversation.conversationId;
  const commands = yield* makeWorkLocationCommands();
  const setLock = (requestId: string, expectedVersion: number, locked = true) =>
    commands(
      {
        action: "set_lock",
        requestId: RequestId.make(requestId),
        conversationId,
        expectedVersion,
        bindingId: caller.bindingId,
        bindingVersion: binding.version,
        locked,
      },
      operatorPrincipal,
    );
  const locked = yield* setLock("lock-tiered-origin", 1, true);
  assert("outcome" in locked && locked.outcome.kind === "success");
  const baseOrigin = {
    conversationId,
    bindingId: caller.bindingId,
    messageId: null,
    initiator: { kind: "bot", botId: bot.botId },
    audience: { kind: "bot_private", botId: bot.botId },
  } as const;
  const actor = { kind: "bot", caller, runId: parent.id } as const;
  const start = (requestId: string, proposed: StartWorkerPayload) =>
    work.startWorker({ requestId: RequestId.make(requestId), payload: proposed }, actor);
  const confirm = (
    requestId: string,
    expectedVersion: number,
    cwd: string,
    proposed: StartWorkerPayload,
  ) =>
    commands(
      {
        action: "confirm",
        requestId: RequestId.make(requestId),
        conversationId,
        expectedVersion,
        target: {
          action: "worker",
          bindingId: caller.bindingId,
          bindingVersion: binding.version,
          environmentId: "local",
          cwd,
          runId: parent.id,
          payload: proposed,
        },
      },
      operatorPrincipal,
    );
  return { bot, sql, parent, conversationId, baseOrigin, setLock, start, confirm };
});

it.live(
  "admits a locked Worker through human confirmation once and dispatches the original run to Pi",
  () =>
    Effect.gen(function* () {
      const { pi, entered, release } = yield* makeWorkerHarness(["Confirmed Worker completed."]);
      const targetCwd = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "worker-approved-location-",
      });
      yield* Effect.gen(function* () {
        const projectId = ProjectId.make("approved-worker-location");
        const {
          bot,
          sql,
          parent,
          conversationId,
          baseOrigin,
          setLock,
          start: startWorker,
          confirm: confirmWorker,
        } = yield* startLockedMain(pi, entered.promise, [
          { projectId, cwd: targetCwd, access: "work" },
        ]);
        const payload: StartWorkerPayload = {
          origin: baseOrigin,
          responsibleBotId: bot.botId,
          projectId,
          parentRunId: parent.id,
          goal: "Prepare the approved report",
          completionCondition: "Return the report",
          prompt: "Prepare only the approved report in the target project.",
        };
        const start = (requestId: string, proposed = payload) => startWorker(requestId, proposed);
        const confirm = (requestId: string, version: number) =>
          confirmWorker(requestId, version, targetCwd, payload);
        expect((yield* start("locked-without-confirmation")).outcome).toMatchObject(denied);
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(1);

        const expiring = yield* confirm("confirm-expiring-worker", 2);
        expect(expiring).toMatchObject({ outcome: { kind: "success" } });
        // Expire only the fixture's consent; production confirmation and admission remain real.
        yield* sql`UPDATE exodus_work_location_confirmations
        SET expires_at = '2000-01-01T00:00:00.000Z' WHERE conversation_id = ${conversationId}`;
        expect((yield* start("expired-worker-confirmation")).outcome).toMatchObject(denied);

        const stale = yield* confirm("confirm-before-lock-change", 2);
        assert("outcome" in stale && stale.outcome.kind === "success");
        const relocked = yield* setLock("renew-worker-lock", 2);
        assert("outcome" in relocked && relocked.outcome.kind === "success");
        expect((yield* start("stale-worker-confirmation")).outcome).toMatchObject(denied);

        const approved = yield* confirm("confirm-current-worker", 3);
        assert("outcome" in approved && approved.outcome.kind === "success");
        expect(yield* confirm("confirm-current-worker", 3)).toEqual(approved);
        expect(yield* confirm("duplicate-before-consumption", 3)).toMatchObject({
          outcome: { kind: "error", error: { _tag: "target_invalidated" } },
        });
        expect(
          (yield* start("changed-worker-prompt", { ...payload, prompt: "Do something else" }))
            .outcome,
        ).toMatchObject(denied);
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
        expect(
          yield* sql`SELECT confirmation_id FROM exodus_work_location_confirmations
        WHERE conversation_id = ${conversationId} AND consumed_at IS NOT NULL`,
        ).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(1);

        const receipt = yield* start("accepted-confirmed-worker");
        assert(receipt.outcome.kind === "success");
        const accepted = yield* decodeWorkerResult(receipt.outcome.value);
        expect(accepted.attempt.parentRunId).toBe(parent.id);
        expect(yield* start("accepted-confirmed-worker")).toEqual(receipt);
        expect((yield* start("duplicate-confirmed-worker")).outcome).toMatchObject(denied);
        const repeated = yield* confirm("confirm-consumed-worker-again", 3);
        expect(repeated).toMatchObject({
          outcome: { kind: "error", error: { _tag: "target_invalidated" } },
        });
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([
          { attempt_id: accepted.attempt.attemptId },
        ]);
        expect(
          yield* sql`SELECT resource_id FROM exodus_work_location_confirmations
        WHERE conversation_id = ${conversationId} AND consumed_at IS NOT NULL`,
        ).toEqual([{ resource_id: accepted.attempt.attemptId }]);
        const terminal = yield* waitForExodusCommit(
          readWorkAttemptByChildThreadInTx(accepted.childThreadId),
          (attempt) => attempt?.phase === "result_committed",
          "10 seconds",
        );
        expect(terminal).toMatchObject({
          terminalOutcome: "completed",
          parentRunId: parent.id,
          attemptId: accepted.attempt.attemptId,
        });
        expect(pi.endpoint.requests).toHaveLength(2);
        expect(JSON.stringify(pi.endpoint.requests[1]?.body)).toContain(payload.prompt);
        const parentSnapshot = yield* readExecutionSnapshot({ runId: parent.id });
        assert(parentSnapshot);
        expect(parentSnapshot.projectId).toBeNull();
        expect(parentSnapshot.allowedToolIds).toContain(ToolId.make(historyTool));
        expect(parentSnapshot.allowedToolIds).toContain(ToolId.make(startWorkerTool));
        expect(parentSnapshot.allowedToolIds).not.toContain(ToolId.make("bash"));
        const parentDeclared = declaredMainTools(pi.endpoint.requests[0]?.body);
        expect(parentDeclared).toContain(historyTool);
        expect(parentDeclared).toContain("tool_search");
        expect(parentDeclared).not.toContain("bash");

        assert(terminal?.runId);
        const workerSnapshot = yield* readExecutionSnapshot({ runId: terminal.runId });
        assert(workerSnapshot);
        expect(workerSnapshot.projectId).toBe(projectId);
        expect(workerSnapshot.workspaceIdentity.cwd).toBe(
          yield* (yield* FileSystem.FileSystem).realPath(targetCwd),
        );
        expect(workerSnapshot.allowedToolIds).toEqual(
          expect.arrayContaining(
            ["read", "grep", "find", "ls", "write", "edit", "bash", projectReadTool].map((id) =>
              ToolId.make(id),
            ),
          ),
        );
        for (const forbidden of workerForbiddenMainTools) {
          expect(workerSnapshot.allowedToolIds).not.toContain(ToolId.make(forbidden));
        }
        const workerDeclared = declaredMainTools(pi.endpoint.requests[1]?.body);
        expect(workerDeclared).toEqual(
          expect.arrayContaining(["read", "grep", "find", "ls", "write", "edit"]),
        );
        if ((yield* HostProcess.Platform) === "linux") {
          expect(workerDeclared).toContain("bash");
        }
        for (const forbidden of workerForbiddenMainTools) {
          expect(workerDeclared).not.toContain(forbidden);
        }
      }).pipe(
        Effect.ensuring(Effect.sync(release.resolve)),
        Effect.scoped,
        Effect.provide(productionPiLayer(pi)),
      );
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "invalidates prior confirmation after project revocation and enforces Worker tool ceilings across project tiers",
  () =>
    Effect.gen(function* () {
      const { pi, entered, release } = yield* makeWorkerHarness([
        "Reconfirmed work Worker completed.",
        "Read-tier Worker completed.",
        "Approved Worker completed.",
      ]);
      const fs = yield* FileSystem.FileSystem;
      const workCwd = yield* fs.makeTempDirectoryScoped({ prefix: "worker-work-tier-" });
      const readCwd = yield* fs.makeTempDirectoryScoped({ prefix: "worker-read-tier-" });
      yield* Effect.gen(function* () {
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const workProjectId = ProjectId.make("worker-work-tier");
        const readProjectId = ProjectId.make("worker-read-tier");
        const { bot, sql, parent, conversationId, baseOrigin, setLock, start, confirm } =
          yield* startLockedMain(pi, entered.promise, [
            { projectId: workProjectId, cwd: workCwd, access: "work" },
            { projectId: readProjectId, cwd: readCwd, access: "read" },
          ]);
        const workPayload: StartWorkerPayload = {
          origin: baseOrigin,
          responsibleBotId: bot.botId,
          projectId: workProjectId,
          parentRunId: parent.id,
          goal: "Run narrowed work Worker",
          completionCondition: "Return work summary",
          prompt: "Execute only within the narrowed work project ceiling.",
          allowedToolIds: [
            "read",
            "write",
            "tool_search",
            historyTool,
            startWorkerTool,
            projectReadTool,
          ].map((id) => ToolId.make(id)),
        };
        const readPayload: StartWorkerPayload = {
          origin: baseOrigin,
          responsibleBotId: bot.botId,
          projectId: readProjectId,
          parentRunId: parent.id,
          goal: "Inspect read-only project",
          completionCondition: "Return read-only summary",
          prompt: "Inspect only the read-only project.",
          allowedToolIds: [
            "read",
            "grep",
            "write",
            "edit",
            "bash",
            "tool_search",
            historyTool,
            startWorkerTool,
            projectReadTool,
          ].map((id) => ToolId.make(id)),
        };

        // Under lock, a read-only project grant cannot confirm or admit a locked Worker.
        expect(
          yield* confirm("confirm-read-tier-while-locked", 2, readCwd, readPayload),
        ).toMatchObject({ outcome: denied });
        expect((yield* start("start-read-tier-while-locked", readPayload)).outcome).toMatchObject(
          denied,
        );

        // Confirm under initial work grant (revision 1), then revoke the project grant.
        const priorConfirmation = yield* confirm(
          "confirm-work-before-revoke",
          2,
          workCwd,
          workPayload,
        );
        assert("outcome" in priorConfirmation && priorConfirmation.outcome.kind === "success");
        expect(
          (yield* revokeProject("revoke-work-project", {
            botId: bot.botId,
            projectId: workProjectId,
            expectedVersion: 1,
          })).outcome.kind,
        ).toBe("success");
        expect(yield* confirm("confirm-while-revoked", 2, workCwd, workPayload)).toMatchObject({
          outcome: denied,
        });

        // While revoked, starting queues a pending project grant instead of reusing prior consent.
        const revokedStart = yield* start("start-while-revoked", workPayload);
        assert(revokedStart.outcome.kind === "success");
        const pendingGrant = yield* decodeGrantPending(revokedStart.outcome.value);
        expect(pendingGrant).toMatchObject({
          kind: "project_grant_pending",
          request: {
            status: "pending",
            botId: bot.botId,
            projectId: workProjectId,
            targetKind: "worker_dispatch",
          },
          workItem: {
            status: "waiting",
            waitingReason: "project_grant_approval",
            currentAttemptId: null,
          },
        });
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
        expect(
          yield* sql`SELECT confirmation_id FROM exodus_work_location_confirmations
          WHERE conversation_id = ${conversationId} AND consumed_at IS NOT NULL`,
        ).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(1);

        // Approving that pending grant cannot bypass the lock or consume the revoked confirmation.
        const approveWhileLocked = yield* dispatch({
          command: ApproveProjectGrantRequestCommand,
          requestId: RequestId.make("approve-revoked-worker-while-locked"),
          payload: {
            requestId: pendingGrant.request.requestId,
            expectedVersion: pendingGrant.request.version,
            access: "work",
          },
        });
        expect(approveWhileLocked.outcome).toMatchObject(denied);
        expect(
          yield* sql`SELECT status, revision FROM exodus_bot_project_grants
          WHERE bot_id = ${bot.botId} AND project_id = ${workProjectId}`,
        ).toEqual([{ status: "revoked", revision: 2 }]);
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(1);

        const rejectedPending = yield* dispatch({
          command: RejectProjectGrantRequestCommand,
          requestId: RequestId.make("reject-revoked-worker-while-locked"),
          payload: {
            requestId: pendingGrant.request.requestId,
            expectedVersion: pendingGrant.request.version,
            reason: "Require explicit re-grant and fresh confirmation",
          },
        });
        expect(rejectedPending.outcome.kind).toBe("success");

        // Re-granting as read (rev 3) or restoring work (rev 4) never revives the rev-1 confirmation.
        expect(
          (yield* grantProject("regrant-work-as-read", {
            botId: bot.botId,
            projectId: workProjectId,
            expectedVersion: 2,
            access: "read",
          })).outcome.kind,
        ).toBe("success");
        expect(
          (yield* start("start-after-regrant-read-with-old-confirm", workPayload)).outcome,
        ).toMatchObject(denied);
        expect(yield* confirm("confirm-after-regrant-read", 2, workCwd, workPayload)).toMatchObject(
          { outcome: denied },
        );

        expect(
          (yield* grantProject("regrant-work-after-revoke", {
            botId: bot.botId,
            projectId: workProjectId,
            expectedVersion: 3,
            access: "work",
          })).outcome.kind,
        ).toBe("success");
        expect(
          (yield* start("start-after-regrant-work-with-old-confirm", workPayload)).outcome,
        ).toMatchObject(denied);
        expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toEqual([]);
        expect(
          yield* sql`SELECT confirmation_id FROM exodus_work_location_confirmations
          WHERE conversation_id = ${conversationId} AND consumed_at IS NOT NULL`,
        ).toEqual([]);
        expect(pi.endpoint.requests).toHaveLength(1);

        // Fresh human confirmation under rev 4 admits the narrowed work-tier Worker to Pi.
        const reconfirmed = yield* confirm("confirm-work-after-regrant", 2, workCwd, workPayload);
        assert("outcome" in reconfirmed && reconfirmed.outcome.kind === "success");
        const workReceipt = yield* start("start-reconfirmed-work-worker", workPayload);
        assert(workReceipt.outcome.kind === "success");
        const workAccepted = yield* decodeWorkerResult(workReceipt.outcome.value);
        const verifyAttempt = Effect.fn("WorkerLocationTest.verifyAttempt")(function* (
          id: typeof workAccepted.attempt.attemptId,
          payload: StartWorkerPayload,
          cwd: string,
          index: number,
          required: string[],
          excluded: string[],
        ) {
          const terminal = yield* waitForExodusCommit(
            readWorkAttemptInTx(id),
            (attempt) => attempt?.phase === "result_committed",
            "10 seconds",
          );
          expect(terminal).toMatchObject({
            terminalOutcome: "completed",
            parentRunId: parent.id,
            attemptId: id,
          });
          assert(terminal?.runId);
          const snapshot = yield* readExecutionSnapshot({ runId: terminal.runId });
          assert(snapshot);
          expect(snapshot.projectId).toBe(payload.projectId);
          expect(snapshot.workspaceIdentity.cwd).toBe(yield* fs.realPath(cwd));
          expect(snapshot.allowedToolIds).toEqual(
            expect.arrayContaining([...required, projectReadTool]),
          );
          expect(pi.endpoint.requests).toHaveLength(index + 1);
          const body = pi.endpoint.requests[index]!.body;
          expect(JSON.stringify(body)).toContain(payload.prompt);
          const declared = declaredMainTools(body);
          expect(declared).toEqual(expect.arrayContaining(required));
          for (const tool of [...excluded, ...workerForbiddenMainTools]) {
            expect(snapshot.allowedToolIds).not.toContain(tool);
            expect(declared).not.toContain(tool);
          }
        });
        yield* verifyAttempt(
          workAccepted.attempt.attemptId,
          workPayload,
          workCwd,
          1,
          ["read", "write", "tool_search"],
          ["edit", "bash", "grep", "find", "ls"],
        );
        expect(
          yield* sql`SELECT grant_revision, resource_id FROM exodus_work_location_confirmations
          WHERE conversation_id = ${conversationId} AND consumed_at IS NOT NULL`,
        ).toEqual([{ grant_revision: 4, resource_id: workAccepted.attempt.attemptId }]);

        // Unlock and run a read-tier project Worker: write/edit/bash stay stripped even when requested.
        const unlocked = yield* setLock("unlock-tiered-origin", 2, false);
        assert("outcome" in unlocked && unlocked.outcome.kind === "success");
        const readReceipt = yield* start("start-read-tier-unlocked", readPayload);
        assert(readReceipt.outcome.kind === "success");
        const readAccepted = yield* decodeWorkerResult(readReceipt.outcome.value);
        yield* verifyAttempt(
          readAccepted.attempt.attemptId,
          readPayload,
          readCwd,
          2,
          ["read", "grep", "tool_search"],
          ["write", "edit", "bash"],
        );
        // Grant and resume happen together. Freeze the tools from the newly approved access.
        expect(
          (yield* revokeProject("revoke-read", {
            botId: bot.botId,
            projectId: readProjectId,
            expectedVersion: 1,
          })).outcome.kind,
        ).toBe("success");
        const waiting = yield* start("await-approval", readPayload);
        assert(waiting.outcome.kind === "success");
        const pending = yield* decodeGrantPending(waiting.outcome.value);
        const approval = yield* dispatch({
          command: ApproveProjectGrantRequestCommand,
          requestId: RequestId.make("approve-worker-with-work-access"),
          payload: {
            requestId: pending.request.requestId,
            expectedVersion: pending.request.version,
            access: "work",
          },
        });
        assert(approval.outcome.kind === "success");
        const approved = yield* decodeGrantApproval(approval.outcome.value);
        const attemptId = approved.resumedWorkItem?.currentAttemptId;
        assert(attemptId);
        expect(approved.resumedWorkItem?.workItemId).toBe(pending.workItem.workItemId);
        yield* verifyAttempt(
          attemptId,
          readPayload,
          readCwd,
          3,
          ["read", "grep", "tool_search", "write", "edit"],
          ["find", "ls"],
        );
      }).pipe(
        Effect.ensuring(Effect.sync(release.resolve)),
        Effect.scoped,
        Effect.provide(productionPiLayer(pi)),
      );
    }).pipe(Effect.provide(piTestServices)),
);
