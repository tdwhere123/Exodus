import {
  DelegatedTaskRequests,
  InternalCommandWrites,
} from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Verify the pinned fixture before registering tests.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  ApproveProjectGrantRequestCommand,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import {
  CommandId,
  ProjectGrantRequestId,
  EntityVersion,
  EventId,
  MessageId,
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  BindingId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { deriveBotSkillId, SetBotSkillsConfigCommand } from "@exodus/contracts/bot";
import { ExecutionSnapshotId, ToolId } from "@exodus/contracts/execution";
import {
  StartWorkerResult,
  WorkProjectGrantPending,
  WorkAnswerRuntimeRequestCommand,
  WorkRetryCommand,
  WorkCancelCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
} from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { ProviderRuntimeRecoveryService } from "../../../src/execution/reactions/ProviderRuntimeRecoveryService.ts";
import {
  ExecutionOutbox,
  layer as effectOutboxLayer,
} from "../../../src/execution/outbox/EffectOutbox.ts";
import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { RuntimeRequestActor } from "../../../src/execution/commands/thread/runtimeRequests.ts";
import {
  OrchestrationEffectWorkerV2,
  runDaemonWithOptions,
} from "../../../src/execution/effects/EffectWorker.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  grantProject,
  insertBinding,
  operatorPrincipal,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { StartWorkerToolName } from "../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import { workerDelegationCommandId } from "../../../src/execution/binding/DispatchEffect.ts";
import { WorkReconciler } from "../../../src/work/attempt/workReconciler.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import {
  listWorkDeliveriesForItemInTx,
  readWorkAttemptByChildThreadInTx,
  readWorkItemInTx,
} from "../../../src/work/item/workStore.ts";
import { productionPiLayer } from "./executionRuntime.testkit.ts";
import { initializeMcp, mcpRequest } from "../access/executionHttpTestkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const readAccepted = Schema.decodeUnknownSync(StartWorkerResult);
const readGrantPending = Schema.decodeUnknownSync(WorkProjectGrantPending);
const waitForWork = Effect.fn("WorkerExecutionTest.waitForWork")(
  function* (childThreadId: ThreadId) {
    const events = yield* OrchestrationEventStore;
    const { commits } = yield* events.subscribeExodusCommits;
    while (true) {
      const attempt = yield* readWorkAttemptByChildThreadInTx(childThreadId);
      if (attempt?.phase === "result_committed") return attempt;
      yield* PubSub.take(commits);
    }
  },
  Effect.scoped,
  Effect.timeout("15 seconds"),
);

it.live("runs protected Workers in a granted target project from active and idle Main", () =>
  Effect.gen(function* () {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const cancelEntered = Promise.withResolvers<void>();
    const releaseCancelled = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      discoverSkills: true,
      replies: [
        {
          chunks: [{ text: "Parent Run finished." }],
          beforeReply: () => {
            entered.resolve();
            return release.promise;
          },
        },
        {
          chunks: [
            {
              toolCalls: [
                {
                  id: "worker-write",
                  name: "write",
                  arguments: { path: "worker-proof.txt", content: "approved" },
                },
              ],
            },
          ],
        },
        { chunks: [{ text: "Target Worker result." }] },
        { chunks: [{ text: "Worker completion received." }] },
        {
          chunks: [
            {
              toolCalls: [
                {
                  id: "worker-once",
                  name: "write",
                  arguments: { path: "once.txt", content: "one decision" },
                },
              ],
            },
          ],
        },
        { chunks: [{ text: "Standalone Worker result." }] },
        { status: 401, message: "Local fixture rejects this attempt" },
        { chunks: [{ text: "Retry result." }] },
        {
          chunks: [{ text: "Cancelled pending result." }],
          beforeReply: () => {
            cancelEntered.resolve();
            return releaseCancelled.promise;
          },
        },
        { chunks: [{ text: "Recovered Worker result." }] },
      ],
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => release.resolve()));
    yield* Effect.addFinalizer(() => Effect.sync(() => releaseCancelled.resolve()));
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const targetCwd = yield* fs.makeTempDirectoryScoped({ prefix: "worker-target-" });
    const writeSkill = Effect.fn("WorkerExecutionTest.writeSkill")(function* (
      cwd: string,
      name: string,
    ) {
      const folder = path.join(cwd, ".pi", "skills", name);
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(
        path.join(folder, "SKILL.md"),
        `---\nname: ${name}\ndescription: Skill ${name}\n---\n${name}\n`,
      );
    });
    yield* writeSkill(pi.cwd, "origin-only");
    yield* writeSkill(targetCwd, "target-only");
    yield* writeSkill(targetCwd, "target-disabled");
    yield* pi.instance.snapshot.refresh;

    yield* Effect.gen(function* () {
      const main = yield* MainService;
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const bots = yield* BotService;
      const auth = yield* SourceAuthorization;
      const projects = yield* ProjectService;
      const orchestration = yield* InternalCommandWrites;
      const projectionReads = yield* ProjectionStoreV2;
      const projectId = ProjectId.make("worker-target");
      const originProjectId = ProjectId.make("worker-origin");
      for (const [id, workspaceRoot] of [
        [originProjectId, pi.cwd],
        [projectId, targetCwd],
      ] as const) {
        yield* projects.create({
          projectId: id,
          workspaceRoot,
          title: id,
          commandId: CommandId.make(`create:${id}`),
        });
      }
      const model = {
        instanceId: pi.instanceId,
        model: "local-contract/baseline",
        effort: "off",
      } as const;
      const { bot, mainConversation } = yield* bots.createBot({
        name: "Fixture Bot",
        identityColor: "sage",
        defaultModel: model,
      });
      const personaDocs = yield* PersonaDocuments;
      yield* personaDocs.updateSelfAgreement({
        botId: bot.botId,
        expectedRevision: null,
        change: "PERSONA_ONLY_FOR_MAIN",
      });
      yield* grantProject("origin-grant", { botId: bot.botId, projectId: originProjectId });
      yield* bots.setSkillEnabled({
        botId: bot.botId,
        enabled: false,
        skillId: deriveBotSkillId({
          scope: "project",
          projectId,
          path: path.join(targetCwd, ".pi", "skills", "target-disabled", "SKILL.md"),
        }),
      });
      const threadId = ThreadId.make("worker-origin-main");
      const bindingId = BindingId.make("worker-origin-binding");
      const timestamp = "2026-11-25T00:00:00.000Z";
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id,project_id,status,revision,created_at,updated_at)
        VALUES (${bot.botId},${projectId},'revoked',1,${timestamp},${timestamp})`;
      yield* sql`
          INSERT INTO exodus_execution_bindings (binding_id, conversation_id, bot_id, kind,
            generation, project_id, cwd, thread_id, status, version, created_at, updated_at)
          VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 1,
            ${originProjectId}, ${pi.cwd}, ${threadId}, 'valid', 1, ${timestamp}, ${timestamp})
        `;
      yield* sql`
          INSERT INTO exodus_current_bindings (binding_id, conversation_id, bot_id, binding_kind,
            scope_project_id, version, updated_at)
          VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', NULL, 1, ${timestamp})
        `;
      yield* orchestration({
        type: "thread.create",
        commandId: CommandId.make("create-worker-origin"),
        threadId,
        projectId: originProjectId,
        title: "Origin Main",
        modelSelection: { instanceId: model.instanceId, model: model.model },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const work = yield* WorkService;
      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
        ) VALUES (
          'wf-cancel-prelaunch', 'prelaunch-check', 1, 'prelaunch-check@1', 'k-prelaunch',
          'Prelaunch Check', 'running', ${timestamp}, ${timestamp}
        )
      `;
      yield* sql`
        INSERT INTO workflow_steps (run_id, name, kind, status, started_at)
        VALUES ('wf-cancel-prelaunch', 'prelaunch', 'agent', 'running', ${timestamp})
      `;
      const unlaunched = yield* work.startWorker(
        {
          requestId: RequestId.make("cancel-before-launch"),
          payload: {
            origin: {
              bindingId: null,
              conversationId: null,
              messageId: null,
              initiator: {
                kind: "workflow_step",
                runId: "wf-cancel-prelaunch",
                stepName: "prelaunch",
              },
              audience: { kind: "bot_private", botId: bot.botId },
            },
            responsibleBotId: bot.botId,
            projectId: originProjectId,
            goal: "Cancelled before dispatch",
            completionCondition: "Produce a result",
            prompt: "Cancelled before dispatch",
          },
        },
        { kind: "workflow_step", runId: "wf-cancel-prelaunch", stepName: "prelaunch" },
      );
      if (unlaunched.outcome.kind !== "success")
        return yield* Effect.die(JSON.stringify(unlaunched.outcome));
      const prelaunch = readAccepted(unlaunched.outcome.value);
      const earlyCancel = yield* main.dispatch({
        command: WorkCancelCommand,
        requestId: RequestId.make("cancel-before-launch-confirm"),
        payload: {
          workItemId: prelaunch.workItem.workItemId,
          expectedVersion: prelaunch.workItem.version,
        },
      });
      expect(earlyCancel.outcome.kind).toBe("success");
      const worker = yield* OrchestrationEffectWorkerV2;
      yield* worker.drain();
      expect(yield* readWorkAttemptByChildThreadInTx(prelaunch.childThreadId)).toMatchObject({
        phase: "result_committed",
        terminalOutcome: "cancelled",
        runId: null,
      });
      expect(yield* readWorkItemInTx(prelaunch.workItem.workItemId)).toMatchObject({
        status: "cancelled",
      });
      expect(
        yield* sql`SELECT thread_id FROM exodus_threads WHERE thread_id = ${prelaunch.childThreadId}`,
      ).toEqual([]);
      expect(
        yield* sql`SELECT status FROM exodus_effect_outbox WHERE thread_id = ${prelaunch.childThreadId}`,
      ).toEqual([{ status: "succeeded" }]);
      expect(pi.endpoint.requests).toHaveLength(0);
      const daemon = yield* runDaemonWithOptions({ concurrency: 4 }).pipe(Effect.forkScoped);
      const admission = yield* CommandAdmission;
      const first = yield* admission.admit(
        {
          command: SetBotSkillsConfigCommand,
          requestId: RequestId.make("worker-test-parent"),
          expectedVersion: null,
          payload: { botId: bot.botId, skills: [] },
        },
        Effect.succeed({
          value: [],
          changes: [],
          effects: [
            {
              threadId,
              snapshot: {
                snapshotId: ExecutionSnapshotId.make("worker-test-origin-snapshot"),
                bindingId,
                bindingGeneration: PositiveInt.make(1),
                conversationId: mainConversation.conversationId,
                projectId: originProjectId,
                t3ThreadId: threadId,
                modelSelection: model,
                workspaceIdentity: {
                  cwd: pi.cwd,
                  cwdSource: "projectRoot",
                  trackedRoots: [],
                  extraRoots: [],
                },
                allowedToolIds: [
                  ToolId.make("read"),
                  ToolId.make("write"),
                  ToolId.make(StartWorkerToolName),
                ],
                toolPolicyRevision: Revision.make(1),
                createdAt: timestamp,
                allowedSkillIds: [
                  deriveBotSkillId({
                    scope: "project",
                    projectId: originProjectId,
                    path: path.join(pi.cwd, ".pi", "skills", "origin-only", "SKILL.md"),
                  }),
                ],
              },
              request: {
                type: "exodus.native.dispatch",
                create: null,
                message: {
                  type: "message.dispatch",
                  messageId: MessageId.make("worker-test-parent"),
                  text: "Original Main prompt",
                  attachments: [],
                  dispatchMode: { type: "start_immediately" },
                  createdBy: "user",
                  creationSource: "web",
                },
              },
            },
          ],
        }),
      );
      expect(first.outcome.kind).toBe("success");
      yield* Effect.promise(() => entered.promise).pipe(Effect.timeout("15 seconds"));
      const caller = yield* auth.readLiveCallerByThread(threadId);
      if (caller === undefined) return yield* Effect.die("Expected a bound Main");
      const initial = yield* projectionReads.getThreadProjection(threadId);
      const run = initial.runs[0]!;
      expect(caller.projectId).toBe(originProjectId);
      expect(JSON.stringify(pi.endpoint.requests[0]?.body)).toContain("origin-only");
      const bypass = yield* Effect.result(
        (yield* DelegatedTaskRequests)({
          type: "delegated_task.request",
          commandId: CommandId.make("direct-worker-bypass"),
          parentThreadId: threadId,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          projectId,
          task: "Bypass Worker admission",
          modelSelection: initial.thread.modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
          completionWake: "never",
        }),
      );
      expect(bypass._tag).toBe("Failure");
      const registry = yield* McpSessionRegistry;
      const { config } = yield* registry.issue({
        threadId,
        providerInstanceId: pi.instanceId,
        execution: { bindingId, bindingGeneration: caller.generation, runId: run.id },
      });
      const session = yield* initializeMcp(config);
      const startFromMcp = Effect.fn("WorkerExecutionTest.startFromMcp")(function* (
        requestId: string,
      ) {
        const response = yield* mcpRequest(
          config,
          "tools/call",
          {
            name: StartWorkerToolName,
            arguments: {
              requestId,
              projectId,
              goal: "Target task",
              completionCondition: "Report the result",
              prompt: "Only use the target workspace",
            },
          },
          session,
        );
        expect(response.status).toBe(200);
        const body = yield* Effect.promise(() => response.text());
        const line = body.split("\n").find((line) => line.startsWith("data: "));
        const reply = JSON.parse(line === undefined ? body : line.slice(6)) as {
          result?: { readonly isError?: boolean; readonly structuredContent?: unknown };
        };
        expect(reply.result?.isError, body).not.toBe(true);
        return reply.result?.structuredContent;
      });
      const base = {
        payload: {
          goal: "Target task",
          completionCondition: "Report the result",
          prompt: "Only use the target workspace",
          responsibleBotId: bot.botId,
          projectId,
          origin: {
            bindingId: caller.bindingId,
            conversationId: caller.conversationId,
            messageId: null,
            audience: { kind: "bot_private" as const, botId: bot.botId },
            initiator: { kind: "bot" as const, botId: bot.botId },
          },
        },
      } as const;
      const blocked = readGrantPending(yield* startFromMcp("blocked-cross-project-worker"));
      expect(blocked).toMatchObject({
        kind: "project_grant_pending",
        request: { status: "pending", botId: bot.botId, projectId, targetKind: "worker_dispatch" },
        workItem: {
          status: "waiting",
          waitingReason: "project_grant_approval",
          currentAttemptId: null,
        },
      });
      expect(
        yield* sql`SELECT thread_id FROM exodus_threads WHERE project_id = ${projectId}`,
      ).toEqual([]);
      const rejected = yield* dispatch({
        command: RejectProjectGrantRequestCommand,
        requestId: RequestId.make("reject-cross-project-worker"),
        payload: {
          requestId: blocked.request.requestId,
          expectedVersion: blocked.request.version,
          reason: "Project access denied",
        },
      });
      expect(rejected.outcome).toMatchObject({
        kind: "success",
        value: {
          request: { status: "rejected" },
          rejectedWorkItem: {
            workItemId: blocked.workItem.workItemId,
            status: "rejected",
            currentAttemptId: null,
          },
        },
      });
      expect(
        yield* sql`
        SELECT bot_id FROM exodus_bot_project_grants WHERE status='active' AND bot_id = ${bot.botId} AND project_id = ${projectId}
      `,
      ).toEqual([]);
      expect(pi.endpoint.requests).toHaveLength(1);
      yield* grantProject("target-grant", {
        botId: bot.botId,
        projectId,
        expectedVersion: 1,
        access: "work",
      });

      const delegated = readAccepted(yield* startFromMcp("cross-project-worker"));
      expect(delegated.attempt.launchMode).toBe("parent_run_delegation");
      const pending = yield* (yield* EventSinkV2)
        .stream({
          bounded: true,
          threadId: delegated.childThreadId,
          afterSequence: 0,
          eventType: "runtime-request.updated",
        })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "runtime-request.updated" && event.payload.status === "pending",
          ),
          Stream.runHead,
          Effect.timeout("15 seconds"),
          Effect.map(Option.getOrThrow),
        );
      if (pending.event.type !== "runtime-request.updated")
        return yield* Effect.die("Expected Worker approval");
      expect(pi.endpoint.requests).toHaveLength(2);
      const runtimeRequestId = pending.event.payload.id;
      const refused = yield* Effect.result(
        orchestration({
          type: "runtime-request.respond",
          commandId: CommandId.make("agent-answers-worker"),
          threadId: delegated.childThreadId,
          requestId: runtimeRequestId,
          decision: "accept",
        }).pipe(Effect.provideService(RuntimeRequestActor, "agent")),
      );
      expect(refused._tag).toBe("Failure");
      const humanAnswer = {
        command: WorkAnswerRuntimeRequestCommand,
        requestId: RequestId.make("human-answers-worker"),
        payload: {
          workItemId: delegated.workItem.workItemId,
          attemptId: delegated.attempt.attemptId,
          childThreadId: delegated.childThreadId,
          runtimeRequestId,
          response: { kind: "approval", decision: "accept" },
        },
      } satisfies CommandEnvelope;
      const [answered, repeated] = yield* Effect.all(
        [dispatch(humanAnswer), dispatch(humanAnswer)],
        { concurrency: "unbounded" },
      );
      expect(answered.outcome.kind).toBe("success");
      expect(repeated).toEqual(answered);
      const conflict = yield* dispatch({
        ...humanAnswer,
        payload: { ...humanAnswer.payload, response: { kind: "approval", decision: "decline" } },
      }).pipe(Effect.flip);
      expect(conflict).toEqual({ _tag: "request_conflict", requestId: humanAnswer.requestId });
      expect(yield* dispatch(humanAnswer)).toEqual(answered);
      const terminal = yield* waitForWork(delegated.childThreadId);
      expect(terminal).toMatchObject({ terminalOutcome: "completed", parentRunId: run.id });
      const targetThread = yield* projectionReads.getThreadProjection(delegated.childThreadId);
      expect(targetThread.thread.projectId).toBe(projectId);
      const snapshot = yield* readExecutionSnapshot({ runId: terminal!.runId! });
      expect(snapshot?.workspaceIdentity.cwd).toBe(targetCwd);
      expect(Object.values(snapshot!.personaVersionRefs)).toEqual([null, null, null, null]);
      const request = JSON.stringify(pi.endpoint.requests[1]?.body);
      expect(request).toContain("target-only");
      expect(request).not.toContain("origin-only");
      expect(request).not.toContain("target-disabled");
      expect(request).not.toContain("PERSONA_ONLY_FOR_MAIN");
      expect(request).not.toContain("update_self_agreement");
      expect(request).not.toContain("update_self_habits");

      const workerResult = yield* lookupFormalSource(terminal!.result!.sourceId);
      expect(workerResult?.owner).toEqual({
        kind: "restricted_work",
        workItemId: delegated.workItem.workItemId,
      });
      expect(yield* auth.authorizeSourceRead(caller, workerResult!)).toEqual({
        decision: "allow",
        subject: "exodus",
      });
      const stranger = yield* bots.createBot({
        name: "Unrelated Bot",
        identityColor: "blue",
        defaultModel: model,
      });
      const strangerThread = ThreadId.make("unrelated-main");
      yield* insertBinding({
        bindingId: BindingId.make("unrelated-binding"),
        conversationId: stranger.mainConversation.conversationId,
        botId: stranger.bot.botId,
        kind: "bot_main",
        projectId: null,
        threadId: strangerThread,
      });
      const strangerCaller = yield* auth.readLiveCallerByThread(strangerThread);
      expect(yield* auth.authorizeSourceRead(strangerCaller!, workerResult!)).toEqual({
        decision: "deny",
        reason: "source_scope_denied",
      });
      const deliveries = yield* listWorkDeliveriesForItemInTx(delegated.workItem.workItemId);
      expect(deliveries).toMatchObject([
        { kind: "result_published", observedByRunId: null, observedAt: null },
      ]);
      for (const command of [WorkMarkUiDeliveredCommand, WorkMarkUserViewedCommand] as const) {
        const receipt = yield* main.dispatch({
          command,
          requestId: RequestId.make(command),
          payload: { deliveryId: deliveries[0]!.deliveryId },
        });
        expect(receipt.outcome.kind).toBe("success");
      }
      expect(yield* listWorkDeliveriesForItemInTx(delegated.workItem.workItemId)).toMatchObject([
        {
          uiDeliveredAt: expect.any(String),
          userViewedAt: expect.any(String),
          observedByRunId: null,
          observedAt: null,
        },
      ]);

      const resultRunId = terminal!.runId!;
      const threadReads = yield* ProjectionStoreV2;
      const resultPage = yield* threadReads.getThreadRecords(
        delegated.childThreadId,
        ["messages"],
        {
          messageRoles: ["assistant"],
          messageRunIds: [resultRunId],
        },
      );
      expect(resultPage.messages.some((message) => message.text === "Target Worker result.")).toBe(
        true,
      );
      const reconciler = yield* WorkReconciler;
      yield* reconciler.observe(
        {
          taskId: terminal!.delegatedTaskId!,
          resultRunId,
          credential: {
            threadId,
            providerInstanceId: pi.instanceId,
            execution: { runId: run.id, bindingId, bindingGeneration: caller.generation },
          },
        },
        auth,
      );
      expect(yield* listWorkDeliveriesForItemInTx(delegated.workItem.workItemId)).toMatchObject([
        { observedByRunId: run.id, observedAt: expect.any(String) },
      ]);
      const completion = yield* (yield* EventSinkV2)
        .stream({ bounded: true, threadId, afterSequence: 0, eventType: "message.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "message.updated" &&
              event.payload.delegatedCompletion?.taskIds.includes(terminal!.delegatedTaskId!) ===
                true,
          ),
          Stream.runHead,
          Effect.timeout("15 seconds"),
          Effect.map(Option.getOrThrow),
        );
      if (completion.event.type !== "message.updated")
        return yield* Effect.die("Expected a Worker wake.");
      const completionMessageId = completion.event.payload.id;
      const pendingWake = (yield* threadReads.getThreadProjection(threadId)).runs.find(
        ({ userMessageId }) => userMessageId === completionMessageId,
      );
      expect(pendingWake?.status).toBe("queued");
      expect(pi.endpoint.requests).toHaveLength(3);
      release.resolve();
      yield* (yield* EventSinkV2)
        .stream({ bounded: true, threadId, afterSequence: 0, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              event.payload.userMessageId === completionMessageId &&
              event.payload.status === "completed",
          ),
          Stream.runHead,
          Effect.timeout("15 seconds"),
          Effect.map(Option.getOrThrow),
        );

      yield* revokeProject("revoke-before-human-confirm", {
        botId: bot.botId,
        projectId,
        expectedVersion: 2,
      });
      expect(yield* auth.authorizeSourceRead(caller, workerResult!)).toMatchObject({
        decision: "deny",
      });
      yield* grantProject("regrant-before-bot-worker", {
        botId: bot.botId,
        projectId,
        expectedVersion: 3,
      });
      const idleThreadId = ThreadId.make("worker-idle-main");
      const idleBindingId = BindingId.make("worker-idle-binding");
      const idleGeneration = caller.generation + 1;
      yield* insertBinding({
        ...caller,
        threadId: idleThreadId,
        bindingId: idleBindingId,
        generation: idleGeneration,
      });
      yield* orchestration({
        type: "thread.create",
        commandId: CommandId.make("create-idle-worker-origin"),
        threadId: idleThreadId,
        projectId: originProjectId,
        title: "Idle Main",
        modelSelection: initial.thread.modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const idleParentRunId = RunId.make("worker-idle-parent-run");
      const idleRootNodeId = NodeId.make("worker-idle-parent-root");
      const idleNow = yield* DateTime.now;
      const eventSink = yield* EventSinkV2;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("worker-idle-parent-run-created"),
            type: "run.updated",
            threadId: idleThreadId,
            runId: idleParentRunId,
            providerInstanceId: pi.instanceId,
            occurredAt: idleNow,
            payload: {
              id: idleParentRunId,
              threadId: idleThreadId,
              ordinal: PositiveInt.make(1),
              providerInstanceId: pi.instanceId,
              modelSelection: initial.thread.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make("worker-idle-parent-message"),
              rootNodeId: idleRootNodeId,
              activeAttemptId: null,
              status: "running",
              requestedAt: idleNow,
              startedAt: idleNow,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("worker-idle-parent-root-node"),
            type: "node.updated",
            threadId: idleThreadId,
            runId: idleParentRunId,
            nodeId: idleRootNodeId,
            providerInstanceId: pi.instanceId,
            occurredAt: idleNow,
            payload: {
              id: idleRootNodeId,
              threadId: idleThreadId,
              runId: idleParentRunId,
              parentNodeId: null,
              rootNodeId: idleRootNodeId,
              kind: "root_turn",
              status: "running",
              countsForRun: true,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              runtimeRequestId: null,
              checkpointScopeId: null,
              startedAt: idleNow,
              completedAt: null,
            },
          },
        ],
      });
      const idleCaller = {
        ...caller,
        bindingId: idleBindingId,
        threadId: idleThreadId,
        generation: PositiveInt.make(idleGeneration),
      };
      const idleOrigin = {
        ...base.payload.origin,
        bindingId: idleBindingId,
      } as const;
      const idle = yield* work.startWorker(
        {
          requestId: RequestId.make("standalone-worker"),
          payload: {
            ...base.payload,
            parentRunId: idleParentRunId,
            origin: idleOrigin,
          },
        },
        { kind: "bot", caller: idleCaller, runId: idleParentRunId },
      );
      if (idle.outcome.kind !== "success") return yield* Effect.die(JSON.stringify(idle.outcome));
      const standalone = readAccepted(idle.outcome.value);
      if (standalone.attempt.executionSnapshotId === null)
        return yield* Effect.die("Worker admission must freeze the dispatch snapshot");
      expect(standalone.attempt).toMatchObject({
        launchMode: "parent_run_delegation",
        parentRunId: idleParentRunId,
        delegatedTaskId: derive.delegatedTaskNode({
          commandId: workerDelegationCommandId(standalone.attempt.executionSnapshotId),
        }),
      });
      const onceRequest = yield* Effect.gen(function* () {
        const { commits } = yield* (yield* OrchestrationEventStore).subscribeExodusCommits;
        while (true) {
          const [pending] = yield* sql<{ id: string; version: number; reason: string }>`
          SELECT request_id AS id,version,reason FROM exodus_project_grant_requests WHERE status='pending'
            AND target_kind='project_access' AND project_id=${projectId}`;
          if (pending) return pending;
          yield* PubSub.take(commits);
        }
      }).pipe(Effect.scoped, Effect.timeout("15 seconds"));
      expect(onceRequest.reason).toContain("once.txt");
      expect(yield* fs.exists(path.join(targetCwd, "once.txt"))).toBe(false);
      const approvedOnce = yield* dispatch({
        requestId: RequestId.make("approve-one-worker-write"),
        command: ApproveProjectGrantRequestCommand,
        payload: {
          requestId: ProjectGrantRequestId.make(onceRequest.id),
          expectedVersion: EntityVersion.make(onceRequest.version),
          access: "work",
          once: true,
        },
      });
      expect(approvedOnce.outcome.kind).toBe("success");
      expect(yield* waitForWork(standalone.childThreadId)).toMatchObject({
        terminalOutcome: "completed",
      });
      expect(yield* readWorkItemInTx(standalone.workItem.workItemId)).toMatchObject({
        status: "completed",
      });
      expect((yield* threadReads.getThreadProjection(threadId)).runs).toMatchObject([
        { id: run.id, status: "completed" },
        { userMessageId: completionMessageId, status: "completed" },
      ]);
      expect(pi.endpoint.requests).toHaveLength(6);
      expect(yield* fs.readFileString(path.join(targetCwd, "once.txt"))).toBe("one decision");
      expect(
        yield* sql`SELECT access FROM exodus_bot_project_grants WHERE bot_id=${bot.botId} AND project_id=${projectId}`,
      ).toEqual([{ access: "read" }]);

      const startIdle = Effect.fn("WorkerExecutionTest.startIdle")(function* (key: string) {
        const receipt = yield* work.startWorker(
          {
            requestId: RequestId.make(key),
            payload: {
              ...base.payload,
              origin: idleOrigin,
            },
          },
          { kind: "bot", caller: idleCaller, runId: idleParentRunId },
        );
        if (receipt.outcome.kind !== "success")
          return yield* Effect.die(JSON.stringify(receipt.outcome));
        return readAccepted(receipt.outcome.value);
      });
      const failure = yield* startIdle("worker-native-failure");
      expect(yield* waitForWork(failure.childThreadId)).toMatchObject({
        terminalOutcome: "failed",
      });
      const waiting = (yield* readWorkItemInTx(failure.workItem.workItemId))!;
      expect(waiting).toMatchObject({ status: "waiting", waitingReason: "failed" });
      const retry = yield* main.dispatch({
        command: WorkRetryCommand,
        requestId: RequestId.make("worker-retry"),
        payload: { workItemId: waiting.workItemId, expectedVersion: waiting.version },
      });
      if (retry.outcome.kind !== "success") return yield* Effect.die(JSON.stringify(retry.outcome));
      const retried = readAccepted(retry.outcome.value);
      expect(retried.attempt.attemptOrdinal).toBe(2);
      expect(yield* waitForWork(retried.childThreadId)).toMatchObject({
        terminalOutcome: "completed",
      });

      const cancelled = yield* startIdle("worker-cancel");
      yield* Effect.promise(() => cancelEntered.promise).pipe(Effect.timeout("15 seconds"));
      const running = (yield* readWorkItemInTx(cancelled.workItem.workItemId))!;
      const cancellation = yield* main.dispatch({
        command: WorkCancelCommand,
        requestId: RequestId.make("cancel-worker"),
        payload: { workItemId: running.workItemId, expectedVersion: running.version },
      });
      expect(cancellation.outcome.kind).toBe("success");
      releaseCancelled.resolve();
      expect(yield* waitForWork(cancelled.childThreadId)).toMatchObject({
        isArchivedLateResult: true,
      });
      expect(yield* readWorkItemInTx(cancelled.workItem.workItemId)).toMatchObject({
        status: "cancelled",
        result: null,
      });

      yield* Fiber.interrupt(daemon);
      yield* worker.drain();
      const recovered = yield* startIdle("worker-with-recoverable-question");
      expect(yield* worker.drain(1)).toBe(1);
      const childThreadId = recovered.childThreadId;
      const projection = yield* threadReads.getThreadProjection(childThreadId);
      const original = projection.runs[0]!;
      const originalSnapshot = yield* readExecutionSnapshot({ runId: original.id });
      expect(originalSnapshot?.snapshotId).toBe(recovered.attempt.executionSnapshotId);
      yield* Effect.flatMap(ExecutionOutbox, (outbox) =>
        outbox.cancelUnsettled({
          threadId: childThreadId,
          effectTypes: ["provider-turn.start"],
          reason: "The original provider process is absent in this restart fixture.",
        }),
      ).pipe(Effect.provide(effectOutboxLayer));

      const now = yield* DateTime.now;
      const requestId = RuntimeRequestId.make("worker-restart-question");
      const nodeId = NodeId.make("worker-restart-question-node");
      const itemId = TurnItemId.make("worker-restart-question-item");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("worker-recovery-run-waiting"),
            type: "run.updated",
            threadId: childThreadId,
            runId: original.id,
            occurredAt: now,
            payload: { ...original, status: "waiting", startedAt: now },
          },
          {
            id: EventId.make("worker-recovery-node"),
            type: "node.updated",
            threadId: childThreadId,
            runId: original.id,
            nodeId,
            occurredAt: now,
            payload: {
              id: nodeId,
              threadId: childThreadId,
              runId: original.id,
              rootNodeId: original.rootNodeId!,
              parentNodeId: original.rootNodeId,
              kind: "user_input_request",
              status: "pending",
              countsForRun: true,
              providerThreadId: original.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              runtimeRequestId: requestId,
              checkpointScopeId: null,
              startedAt: now,
              completedAt: null,
            },
          },
          {
            id: EventId.make("worker-recovery-request"),
            type: "runtime-request.updated",
            threadId: childThreadId,
            runId: original.id,
            nodeId,
            occurredAt: now,
            payload: {
              id: requestId,
              nodeId,
              kind: "user_input",
              status: "pending",
              providerTurnId: null,
              nativeRequestRef: null,
              createdAt: now,
              resolvedAt: null,
              responseCapability: {
                type: "live",
                providerSessionId: ProviderSessionId.make("lost-worker-session"),
              },
            },
          },
          {
            id: EventId.make("worker-recovery-item"),
            type: "turn-item.updated",
            threadId: childThreadId,
            runId: original.id,
            nodeId,
            occurredAt: now,
            payload: {
              id: itemId,
              threadId: childThreadId,
              runId: original.id,
              nodeId,
              providerThreadId: original.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: projection.turnItems.length + 1,
              type: "user_input_request",
              requestId,
              status: "pending",
              title: null,
              questions: [
                {
                  id: "choice",
                  question: "Which color?",
                  header: "Color",
                  multiSelect: false,
                  required: true,
                  options: [
                    { label: "Green", description: "Green" },
                    { label: "Blue", description: "Blue" },
                  ],
                },
              ],
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });
      const recovery = yield* ProviderRuntimeRecoveryService;
      yield* recovery.recover;
      const afterRestart = yield* threadReads.getThreadProjection(childThreadId);
      expect(afterRestart.runs.find(({ id }) => id === original.id)?.status).toBe("cancelled");
      expect(afterRestart.runtimeRequests.find(({ id }) => id === requestId)).toMatchObject({
        status: "pending",
        responseCapability: { type: "message" },
      });

      const answerId = RequestId.make("recovered-worker-answer");
      const colors = ["Green", "Blue"];
      const answers = yield* Effect.forEach(
        colors,
        (color) =>
          Effect.result(
            dispatch({
              command: WorkAnswerRuntimeRequestCommand,
              requestId: answerId,
              payload: {
                workItemId: recovered.workItem.workItemId,
                attemptId: recovered.attempt.attemptId,
                childThreadId,
                runtimeRequestId: requestId,
                response: { kind: "user_input", answers: { choice: color } },
              },
            }),
          ),
        { concurrency: "unbounded" },
      );
      expect(answers.filter(Result.isSuccess)).toHaveLength(1);
      expect(answers.find(Result.isFailure)?.failure).toEqual({
        _tag: "request_conflict",
        requestId: answerId,
      });
      const winner = colors[answers.findIndex(Result.isSuccess)];
      yield* worker.drain();
      const effects = yield* sql`
        SELECT effect_type AS type, status, last_error AS error
        FROM exodus_effect_outbox WHERE thread_id = ${childThreadId}
      `;
      expect(effects).toContainEqual({
        type: "exodus.worker.answer",
        status: "succeeded",
        error: null,
      });
      yield* runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const resumed = yield* waitForWork(childThreadId);
      expect(resumed).toMatchObject({
        terminalOutcome: "completed",
        attemptId: recovered.attempt.attemptId,
        runId: original.id,
      });
      const native = yield* threadReads.getThreadProjection(childThreadId);
      const successorRun = native.runs.find(({ id }) => id !== original.id)!;
      expect(successorRun.status).toBe("completed");
      const successor = yield* readExecutionSnapshot({ runId: successorRun.id });
      expect(successor?.snapshotId).not.toBe(originalSnapshot!.snapshotId);
      expect(successor).toEqual({ ...originalSnapshot, snapshotId: successor!.snapshotId });
      const published = yield* lookupFormalSource(resumed.result!.sourceId);
      const resultMessage = native.messages.find(
        (message) => message.runId === successorRun.id && message.role === "assistant",
      );
      expect(published?.locator).toMatchObject({
        kind: "thread_message",
        messageId: resultMessage!.id,
      });
      expect(yield* readWorkItemInTx(recovered.workItem.workItemId)).toMatchObject({
        status: "completed",
      });
      expect(
        yield* sql`
        SELECT status FROM exodus_effect_outbox
        WHERE thread_id = ${childThreadId} AND effect_type = 'exodus.worker.answer'
      `,
      ).toEqual([{ status: "succeeded" }]);
      expect(
        native.messages.filter(({ id }) => id === MessageId.make(`async-answer:${requestId}`)),
      ).toMatchObject([{ text: `Which color?\n${winner}` }]);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);
