// @effect-diagnostics nodeBuiltinImport:off - require the pinned runtime at suite registration.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
  BindingId,
  RequestId,
  Revision,
  SourceId,
  type ConversationId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND, ToolId, type ExecutionRun } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  CompactionId,
  ForkBringBackConclusionCommand,
  ForkBringBackConclusionResult,
  ForkCreateNativeCommand,
  ForkCreateResult,
  ForkCreateSummaryContinuationCommand,
  ForkSendMessageCommand,
  ForkSendMessageResult,
  ForkUpdateModelOverrideCommand,
  RoomCreateCommand,
  RoomSendMessageCommand,
  SegmentSwitchResult,
} from "@exodus/contracts/conversation";
import { CreateBotsToolName, deriveBotSkillId, EditAboutMeCommand } from "@exodus/contracts/bot";
import { GrantBotProjectCommand, RevokeBotProjectCommand } from "@exodus/contracts/access";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { AGENT_THREAD_ENV } from "@exodus/shared/host/env";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { McpSessionRegistry } from "../../../src/transport/mcp/server/McpSessionRegistry.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import {
  insertCompactionRecordInTx,
  readHandoffEvidenceByBinding,
} from "../../../src/conversation/chapter/chapterStore.ts";
import { ForkService } from "../../../src/conversation/fork/forkService.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import { makeProjectionSubscription } from "../../../src/transport/ws/streams/ProjectionStream.ts";
import {
  mainMessageDigest,
  mainMessageSourceId,
  mainReplySourceId,
} from "../../../src/source/reader/mainMessageSources.ts";
import { TimelineQuery } from "../../../src/conversation/timeline/timelineQuery.ts";
import { initializeMcp, mcpRequest } from "../access/executionHttpTestkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import { type ModelReply } from "../model/localModelEndpoint.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

const decodeCreateResult = Schema.decodeUnknownSync(ForkCreateResult);
const decodeSendResult = Schema.decodeUnknownSync(ForkSendMessageResult);
const decodeBringBackResult = Schema.decodeUnknownSync(ForkBringBackConclusionResult);
const decodeSwitchResult = Schema.decodeUnknownSync(SegmentSwitchResult);

type PiFixture = Effect.Success<ReturnType<typeof makePiTestHarness>>;

function makeDualModelProvider(pi: PiFixture): ServerProvider {
  return {
    instanceId: pi.instanceId,
    driver: PI_DRIVER_KIND,
    enabled: true,
    installed: true,
    version: "1.6.0",
    status: "ready",
    auth: { status: "authenticated", type: "pi" },
    checkedAt: "2026-11-26T00:00:00.000Z",
    models: [
      { slug: "local-contract/baseline", name: "Baseline", isCustom: false, capabilities: null },
      { slug: pi.model, name: "Deliberate", isCustom: false, capabilities: null },
    ],
    slashCommands: [],
    skills: [],
  };
}

function sha256Hex(text: string): string {
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

function gatedReply(reply: ModelReply) {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return {
    reply: {
      ...reply,
      beforeReply: () => {
        reached.resolve();
        return release.promise;
      },
    },
    reached: Effect.promise(() => reached.promise).pipe(Effect.timeout("15 seconds")),
    release: Effect.sync(() => release.resolve()),
  };
}

const writeSkillFile = Effect.fn("ForkE2E.writeSkill")(function* (dir: string, name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skillDir = path.join(dir, name);
  yield* fs.makeDirectory(skillDir, { recursive: true });
  const filePath = path.join(skillDir, "SKILL.md");
  yield* fs.writeFileString(
    filePath,
    `---\nname: ${name}\ndescription: Skill ${name}\n---\nSkill body: ${name}\n`,
  );
  return filePath;
});

const terminalStatuses = ["completed", "failed", "interrupted", "cancelled"] as const;

const awaitRunStatus = Effect.fn("ForkE2E.awaitRunStatus")(function* (
  threadId: ThreadId,
  messageId: MessageId,
  statuses: ReadonlyArray<ExecutionRun["status"]>,
) {
  const projectionReads = yield* ProjectionStoreV2;
  const current = yield* projectionReads.getThreadProjection(threadId).pipe(
    Effect.map((proj) =>
      proj.runs.find((run) => run.userMessageId === messageId && statuses.includes(run.status)),
    ),
    Effect.orElseSucceed(() => undefined),
  );
  if (current !== undefined) return current;
  const found = yield* (yield* EventSinkV2)
    .stream({ bounded: true, threadId, afterSequence: 0 })
    .pipe(
      Stream.filter(
        ({ event }) =>
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.userMessageId === messageId &&
          statuses.includes(event.payload.status),
      ),
      Stream.runHead,
      Effect.timeoutOrElse({
        duration: "25 seconds",
        orElse: () =>
          Effect.die(
            new Error(`Timed out waiting for run status (${statuses.join(",")}) on ${threadId}`),
          ),
      }),
    );
  const { event } = Option.getOrThrow(found);
  if (event.type !== "run.created" && event.type !== "run.updated") {
    throw new Error("Expected run lifecycle event");
  }
  return event.payload;
});

function parseMcpToolNames(raw: string): ReadonlyArray<string> {
  for (const line of raw.split("\n")) {
    const data = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
    if (!data.startsWith("{")) continue;
    const parsed = JSON.parse(data) as {
      readonly result?: { readonly tools?: ReadonlyArray<{ readonly name: string }> };
    };
    if (parsed.result?.tools !== undefined) {
      return parsed.result.tools.map((tool) => tool.name);
    }
  }
  return [];
}

const launchedSkillsForThread = (pi: PiFixture, threadId: ThreadId): ReadonlyArray<string> => {
  const match = pi.launches.find(
    (entry) =>
      ChildProcess.isStandardCommand(entry.command) &&
      entry.command.options.env?.[AGENT_THREAD_ENV] === threadId,
  );
  const command = match?.command;
  if (command === undefined || !ChildProcess.isStandardCommand(command)) return [];
  return command.args.flatMap((arg, index) => {
    const next = command.args[index + 1];
    return arg === "--skill" && typeof next === "string" ? [next] : [];
  });
};

it.live(
  "executes native Fork at settled cut point with queued Run exclusion, independent model override, Skills/Persona isolation, timeline anchor, and zero-wake bring-back",
  () =>
    Effect.gen(function* () {
      const second = gatedReply({ chunks: [{ text: "POST_CUT_RUN_2_ANSWER" }] });
      const forkFirst = gatedReply({
        chunks: [{ text: "Fork investigation confirmed lexer fix." }],
      });
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* second.release;
          yield* forkFirst.release;
        }),
      );

      const pi = yield* makePiTestHarness({
        discoverSkills: true,
        replies: [
          { chunks: [{ text: "CUT_RUN_1_ANSWER" }] },
          second.reply,
          forkFirst.reply,
          { chunks: [{ text: "Fork second turn answer on deliberate." }] },
          { chunks: [{ text: "Main turn answer still on baseline." }] },
        ],
      });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projADir = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "fork-e2e-proj-a-",
      });
      const projBDir = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "fork-e2e-proj-b-",
      });
      const globalSkillsDir = path.join(pi.agentDir, "skills");
      const globalEnabledPath = yield* writeSkillFile(globalSkillsDir, "fork-global-enabled");
      const globalDisabledPath = yield* writeSkillFile(globalSkillsDir, "fork-global-disabled");
      const projASkillPath = yield* writeSkillFile(
        path.join(projADir, ".pi", "skills"),
        "fork-project-a-only",
      );
      const projBSkillPath = yield* writeSkillFile(
        path.join(projBDir, ".pi", "skills"),
        "fork-project-b-only",
      );
      yield* pi.instance.snapshot.refresh;

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const bots = yield* BotService;
        const main = yield* MainService;
        const projects = yield* ProjectService;
        const projectionReads = yield* ProjectionStoreV2;
        const events = yield* EventSinkV2;
        const registry = yield* McpSessionRegistry;
        const timeline = yield* TimelineQuery;
        const sql = yield* SqlClient.SqlClient;

        const projA = ProjectId.make("fork-project-a");
        const projB = ProjectId.make("fork-project-b");
        for (const [projectId, workspaceRoot, title] of [
          [projA, projADir, "Project Alpha"],
          [projB, projBDir, "Project Beta"],
        ] as const) {
          yield* projects.create({
            commandId: CommandId.make(`create-${projectId}`),
            projectId,
            workspaceRoot,
            title,
          });
        }

        const { bot } = yield* bots.createBot({
          name: "Fork Analyst",
          identityColor: "sage",
          defaultModel: {
            instanceId: pi.instanceId,
            model: "local-contract/baseline",
            effort: "off",
          },
        });
        const personaDocs = yield* PersonaDocuments;
        yield* personaDocs.updateSelfAgreement({
          botId: bot.botId,
          expectedRevision: null,
          change: "EXODUS_FORK_SELF_AGREEMENT_MARKER",
        });
        const aboutReceipt = yield* dispatch({
          requestId: RequestId.make("req-edit-about-me"),
          command: EditAboutMeCommand,
          payload: { expectedRevision: null, content: "EXODUS_FORK_ABOUT_ME_MARKER" },
        } satisfies CommandEnvelope);
        expect(aboutReceipt.outcome.kind).toBe("success");

        const grantA = yield* dispatch({
          requestId: RequestId.make("req-grant-fork-proj-a"),
          expectedVersion: null,
          command: GrantBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projA,
            reason: "Allow native Fork in Project A",
          },
        } satisfies CommandEnvelope);
        expect(grantA.outcome.kind).toBe("success");

        yield* bots.setSkillEnabled({
          botId: bot.botId,
          skillId: deriveBotSkillId({
            scope: "pi_global",
            projectId: null,
            path: globalEnabledPath,
          }),
          enabled: true,
        });
        yield* bots.setSkillEnabled({
          botId: bot.botId,
          skillId: deriveBotSkillId({
            scope: "pi_global",
            projectId: null,
            path: globalDisabledPath,
          }),
          enabled: false,
        });
        yield* bots.setSkillEnabled({
          botId: bot.botId,
          skillId: deriveBotSkillId({
            scope: "project",
            projectId: projA,
            path: projASkillPath,
          }),
          enabled: true,
        });
        yield* bots.setSkillEnabled({
          botId: bot.botId,
          skillId: deriveBotSkillId({
            scope: "project",
            projectId: projB,
            path: projBSkillPath,
          }),
          enabled: true,
        });

        const swReceipt = yield* dispatch({
          requestId: RequestId.make("req-main-switch-a"),
          expectedVersion: null,
          command: "segment.switchProject",
          payload: { botId: bot.botId, projectId: projA },
        } satisfies CommandEnvelope);
        expect(swReceipt.outcome.kind).toBe("success");
        const switched = decodeSwitchResult(
          (swReceipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        assert(switched.kind === "switched");

        // Run 1 completed, Run 2 completed (after queueing Run 3 while paused so Run 3 remains queued).
        const send1 = (yield* main.send({ botId: bot.botId, text: "CUT_RUN_1_FACT" })).result;
        const run1 = yield* awaitRunStatus(send1.threadId, send1.messageId, terminalStatuses);
        expect(run1.status).toBe("completed");

        const send2 = (yield* main.send({ botId: bot.botId, text: "POST_CUT_RUN_2_EXCLUDED" }))
          .result;
        yield* second.reached;
        const run2 = yield* awaitRunStatus(send2.threadId, send2.messageId, ["running"]);
        const send3 = (yield* main.send({ botId: bot.botId, text: "QUEUED_RUN_3_EXCLUDED" }))
          .result;
        const run3Queued = yield* awaitRunStatus(send3.threadId, send3.messageId, ["queued"]);
        expect(run3Queued.status).toBe("queued");

        yield* events.write({
          events: [
            {
              type: "thread.queue-pause-updated",
              id: EventId.make("hold-main-queue-run-3"),
              threadId: send1.threadId,
              occurredAt: yield* DateTime.now,
              payload: {
                version: 1,
                hold: {
                  reason: "user_stop",
                  runId: run2.id,
                  interruptCommandId: CommandId.make("hold-main-q3"),
                  steerClear: { status: "reconciled", messageIds: [] },
                },
              },
            },
          ],
        });
        yield* second.release;
        expect(
          (yield* awaitRunStatus(send2.threadId, send2.messageId, terminalStatuses)).status,
        ).toBe("completed");

        // The native plan survives a failed Exodus commit and replays for the same request.
        const requestsBeforeFork = pi.endpoint.requestCount;
        const createFork = {
          requestId: RequestId.make("req-native-fork-cut-1"),
          command: ForkCreateNativeCommand,
          payload: {
            originConversationId: switched.conversationId,
            originBindingId: switched.binding.bindingId,
            originCutRunId: run1.id,
            title: "Lexer cut-point investigation",
          },
        } satisfies CommandEnvelope;
        yield* sql`
          CREATE TEMP TRIGGER fail_native_fork_receipt
          BEFORE INSERT ON exodus_command_receipts
          WHEN NEW.request_id = 'req-native-fork-cut-1'
          BEGIN SELECT RAISE(ABORT, 'interrupted native fork admission'); END
        `;
        expect(yield* Effect.flip(main.dispatch(createFork))).toEqual({ _tag: "internal_fault" });
        yield* sql`DROP TRIGGER fail_native_fork_receipt`;
        expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
        const [nativePlan] = yield* sql<{ readonly aggregate_id: string }>`
          SELECT aggregate_id FROM exodus_command_receipts
          WHERE command_type = 'thread.fork' AND status = 'accepted'
        `;
        expect(nativePlan).toBeDefined();
        expect(
          yield* Effect.flip(
            main.dispatch({
              ...createFork,
              payload: { ...createFork.payload, title: "A different request" },
            }),
          ),
        ).toEqual({ _tag: "request_conflict", requestId: createFork.requestId });

        const createForkReceipt = yield* main.dispatch(createFork);
        expect(createForkReceipt.outcome.kind).toBe("success");
        const created = decodeCreateResult(
          (createForkReceipt.outcome as { readonly kind: "success"; readonly value: unknown })
            .value,
        );
        assert(created.kind === "created");
        expect(created.fork.status).toBe("pending_native_fork");
        expect(created.fork.threadId).toBe(nativePlan?.aggregate_id);
        expect((yield* main.dispatch(createFork)).receiptId).toBe(createForkReceipt.receiptId);
        expect(created.fork.botId).toBe(bot.botId);
        expect(created.fork.originCutRunId).toBe(run1.id);
        expect(created.fork.projectId).toBe(projA);
        expect(created.fork.threadId).not.toBe(send1.threadId);
        expect(pi.endpoint.requestCount).toBe(requestsBeforeFork);

        const forkBeforeSend = yield* projectionReads.getThreadProjection(created.fork.threadId);
        expect(forkBeforeSend.runs).toEqual([]);
        expect(forkBeforeSend.thread.queuePause).toBeUndefined();
        expect(forkBeforeSend.contextTransfers).toMatchObject([
          { status: "pending", resolution: null, targetRunId: null },
        ]);
        const pendingRuler = yield* timeline.readRuler({ conversationId: switched.conversationId });
        expect(pendingRuler.anchors).toContainEqual(
          expect.objectContaining({
            kind: "fork_cut_point",
            forkConversationId: created.fork.forkConversationId,
            status: "pending_native_fork",
          }),
        );
        expect(
          (yield* projectionReads.getThreadProjection(send1.threadId)).runs.at(-1)?.status,
        ).toBe("queued");

        const exodusEvents = yield* OrchestrationEventStore;
        const beforeActivation = yield* exodusEvents.latestExodusSequence;
        const activation = yield* exodusEvents.subscribeExodusCommits;
        // Send first Fork message via root CommandDispatch.
        const forkSend1Receipt = yield* dispatch({
          requestId: RequestId.make("req-fork-send-1"),
          command: ForkSendMessageCommand,
          payload: {
            forkConversationId: created.fork.forkConversationId,
            text: "FORK_TURN_1_PROMPT",
          },
        } satisfies CommandEnvelope);
        expect(forkSend1Receipt.outcome).toEqual({ kind: "success", value: expect.anything() });
        const forkSent1 = decodeSendResult(
          (forkSend1Receipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        assert(forkSent1.kind === "accepted");
        expect(forkSent1.allowedToolIds).not.toContain(ToolId.make(CreateBotsToolName));

        // While Fork Run 1 is open at model endpoint, verify MCP exposes Bot tools without create_bots.
        yield* forkFirst.reached;
        yield* PubSub.take(activation.commits).pipe(Effect.timeout("5 seconds"));
        const activationEvents = yield* exodusEvents.readExodusEventsPage({
          afterSequence: beforeActivation,
          throughSequence: yield* exodusEvents.latestExodusSequence,
          limit: 20,
        });
        expect(activationEvents.map(({ event }) => event.change)).toContainEqual(
          expect.objectContaining({
            kind: "upsert",
            entity: expect.objectContaining({
              entity: "fork",
              value: expect.objectContaining({
                forkConversationId: created.fork.forkConversationId,
                status: "active",
              }),
            }),
          }),
        );
        const activated = (yield* main.dispatch(createFork)).outcome;
        assert(activated.kind === "success");
        const activeFork = decodeCreateResult(activated.value);
        assert(activeFork.kind === "created");
        expect(activeFork.fork.status).toBe("active");
        const forkRun1Running = (yield* projectionReads.getThreadProjection(
          created.fork.threadId,
        )).runs.find((r) => r.userMessageId === forkSent1.messageId)!;
        const { config: forkMcpCfg } = yield* registry.issue({
          threadId: created.fork.threadId,
          providerInstanceId: pi.instanceId,
          execution: {
            bindingId: created.binding.bindingId,
            bindingGeneration: created.binding.generation,
            runId: forkRun1Running.id,
          },
        });
        const forkMcpSession = yield* initializeMcp(forkMcpCfg);
        const toolsListRes = yield* mcpRequest(forkMcpCfg, "tools/list", {}, forkMcpSession);
        const mcpTools = parseMcpToolNames(yield* Effect.promise(() => toolsListRes.text()));
        expect(mcpTools).not.toContain(CreateBotsToolName);

        yield* forkFirst.release;
        const forkRun1 = yield* awaitRunStatus(
          created.fork.threadId,
          forkSent1.messageId,
          terminalStatuses,
        );
        expect(forkRun1.status).toBe("completed");

        // Verify local endpoint saw Run 1 cut history, Bot identity/persona, and excluded Run 2/3.
        const forkReq1Body = pi.endpoint.requests[2]!.body as { readonly model?: string };
        const forkReq1Json = JSON.stringify(forkReq1Body);
        expect(forkReq1Body.model).toBe("baseline");
        expect(forkReq1Json).toContain("CUT_RUN_1_FACT");
        expect(forkReq1Json).toContain("CUT_RUN_1_ANSWER");
        expect(forkReq1Json).toContain("EXODUS_FORK_SELF_AGREEMENT_MARKER");
        expect(forkReq1Json).toContain("EXODUS_FORK_ABOUT_ME_MARKER");
        expect(forkReq1Json).toContain("You are working in a Fork with the same Bot identity.");
        expect(forkReq1Json).not.toContain("POST_CUT_RUN_2_EXCLUDED");
        expect(forkReq1Json).not.toContain("POST_CUT_RUN_2_ANSWER");
        expect(forkReq1Json).not.toContain("QUEUED_RUN_3_EXCLUDED");

        // Verify Pi child process was spawned on a distinct child session file and inherited only allowed Skills.
        const mainProj = yield* projectionReads.getThreadProjection(send1.threadId);
        const forkProj = yield* projectionReads.getThreadProjection(created.fork.threadId);
        const parentSessionFile = mainProj.providerThreads.find(
          ({ id }) => id === run1.providerThreadId,
        )?.nativeThreadRef?.nativeId;
        const childSessionFile = forkProj.providerThreads[0]?.nativeThreadRef?.nativeId;
        expect(childSessionFile).toEqual(expect.any(String));
        expect(childSessionFile).not.toBe(parentSessionFile);
        expect(forkProj.contextTransfers).toMatchObject([
          {
            status: "consumed",
            resolution: {
              strategy: "native_fork",
              providerThreadRef: { nativeId: childSessionFile },
            },
          },
        ]);
        expect(forkProj.contextHandoffs).toEqual([]);
        expect((yield* fs.readFileString(childSessionFile!)).split("\n")[0]).toContain(
          JSON.stringify(parentSessionFile),
        );
        const launchedSkills = launchedSkillsForThread(pi, created.fork.threadId);
        expect(launchedSkills).toEqual([
          yield* fs.realPath(globalEnabledPath),
          yield* fs.realPath(projASkillPath),
        ]);
        expect(launchedSkills).not.toContain(yield* fs.realPath(globalDisabledPath));
        expect(launchedSkills).not.toContain(yield* fs.realPath(projBSkillPath));

        // Independent model override changes Fork runs without mutating Bot default model.
        const overrideReceipt = yield* dispatch({
          requestId: RequestId.make("req-fork-model-override"),
          command: ForkUpdateModelOverrideCommand,
          payload: {
            forkConversationId: created.fork.forkConversationId,
            modelOverride: { instanceId: pi.instanceId, model: pi.model, effort: "off" },
            expectedVersion: activeFork.fork.version,
          },
        } satisfies CommandEnvelope);
        expect(overrideReceipt.outcome.kind).toBe("success");
        expect((yield* main.getState(bot.botId))?.bot.defaultModel?.model).toBe(
          "local-contract/baseline",
        );

        const forkSend2Receipt = yield* dispatch({
          requestId: RequestId.make("req-fork-send-2"),
          command: ForkSendMessageCommand,
          payload: {
            forkConversationId: created.fork.forkConversationId,
            text: "FORK_TURN_2_DELIBERATE",
          },
        } satisfies CommandEnvelope);
        expect(forkSend2Receipt.outcome.kind).toBe("success");
        const forkSent2 = decodeSendResult(
          (forkSend2Receipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        assert(forkSent2.kind === "accepted");
        expect(
          (yield* awaitRunStatus(created.fork.threadId, forkSent2.messageId, terminalStatuses))
            .status,
        ).toBe("completed");
        expect((pi.endpoint.requests[3]!.body as { readonly model?: string }).model).toBe(
          "deliberate",
        );

        // Unblock Main's held queue and verify Main still runs Bot's baseline default model.
        const mainPause = (yield* projectionReads.getThreadProjection(send1.threadId)).thread
          .queuePause!;
        const mainSend4 = (yield* main.send({
          botId: bot.botId,
          text: "MAIN_AFTER_FORK_OVERRIDE",
          heldQueueDisposition: {
            action: "clear_and_send",
            expectedPauseVersion: mainPause.version,
          },
        })).result;
        expect(
          (yield* awaitRunStatus(mainSend4.threadId, mainSend4.messageId, terminalStatuses)).status,
        ).toBe("completed");
        expect((pi.endpoint.requests[4]!.body as { readonly model?: string }).model).toBe(
          "baseline",
        );

        // Zero-wake bring-back conclusion citing Fork assistant reply writes pure citation without waking Pi.
        const forkAssistantReply = forkProj.messages.find(
          (msg) => msg.runId === forkRun1.id && msg.role === "assistant" && !msg.streaming,
        );
        expect(forkAssistantReply).toBeDefined();
        const requestsBeforeBringBack = pi.endpoint.requestCount;
        const mainRunsBeforeBringBack = (yield* sql<{ readonly cnt: number }>`
            SELECT COUNT(*) AS cnt FROM exodus_runs WHERE thread_id = ${send1.threadId}
          `)[0]!.cnt;

        const bringBackReceipt = yield* dispatch({
          requestId: RequestId.make("req-bring-back-1"),
          command: ForkBringBackConclusionCommand,
          payload: {
            forkConversationId: created.fork.forkConversationId,
            citedSource: {
              sourceId: SourceId.make(`main-reply:${forkAssistantReply!.id}`),
              revision: Revision.make(1),
            },
            note: "Confirmed lexer fix in isolated fork branch.",
          },
        } satisfies CommandEnvelope);
        expect(bringBackReceipt.outcome.kind).toBe("success");
        const brought = decodeBringBackResult(
          (bringBackReceipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        expect(brought.zeroWake).toBe(true);
        expect(pi.endpoint.requestCount).toBe(requestsBeforeBringBack);

        const mainRunsAfterBringBack = (yield* sql<{ readonly cnt: number }>`
            SELECT COUNT(*) AS cnt FROM exodus_runs WHERE thread_id = ${send1.threadId}
          `)[0]!.cnt;
        expect(mainRunsAfterBringBack).toBe(mainRunsBeforeBringBack);

        const ruler = yield* timeline.readRuler({ conversationId: switched.conversationId });
        expect(
          ruler.anchors.some(
            (anchor) =>
              anchor.kind === "fork_cut_point" &&
              anchor.forkConversationId === created.fork.forkConversationId &&
              anchor.originCutRunId === run1.id &&
              anchor.status === "active",
          ),
        ).toBe(true);
      }).pipe(Effect.provide(productionPiLayer(pi, { provider: makeDualModelProvider(pi) })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "fails strict native Fork closed at planning and runtime with zero portable history requests and rejects unsupported origins",
  () =>
    Effect.gen(function* () {
      const run2Gate = gatedReply({ chunks: [{ text: "Main Run 2 completed" }] });
      yield* Effect.addFinalizer(() => run2Gate.release);
      const pi = yield* makePiTestHarness({
        replies: [
          { chunks: [{ text: "Room baseline reply" }] },
          { chunks: [{ text: "Main Run 1 completed" }] },
          run2Gate.reply,
          { chunks: [{ text: "Main Run 3 completed" }] },
        ],
      });
      const fs = yield* FileSystem.FileSystem;
      const projDir = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "fork-fail-proj-",
      });

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const bots = yield* BotService;
        const main = yield* MainService;
        const projects = yield* ProjectService;
        const projectionReads = yield* ProjectionStoreV2;
        const forks = yield* ForkService;
        const eventStore = yield* OrchestrationEventStore;
        const timeline = yield* TimelineQuery;
        const sql = yield* SqlClient.SqlClient;

        const projA = ProjectId.make("strict-fail-proj-a");
        const projB = ProjectId.make("strict-fail-proj-b");
        yield* projects.create({
          commandId: CommandId.make("create-strict-a"),
          projectId: projA,
          workspaceRoot: projDir,
          title: "Strict Fail A",
        });

        const { bot } = yield* bots.createBot({
          name: "Strict Bot",
          identityColor: "amber",
          defaultModel: {
            instanceId: pi.instanceId,
            model: "local-contract/baseline",
            effort: "off",
          },
        });
        const grantReceipt = yield* dispatch({
          requestId: RequestId.make("req-strict-grant-a"),
          expectedVersion: null,
          command: GrantBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projA,
            reason: "Allow strict fork test",
          },
        } satisfies CommandEnvelope);
        expect(grantReceipt.outcome.kind).toBe("success");

        // Create a Room, settle one coordinator turn so a real bot_room binding exists, and verify native Fork rejects Room origin cleanly.
        const roomReceipt = yield* dispatch({
          requestId: RequestId.make("req-strict-room"),
          command: RoomCreateCommand,
          payload: {
            name: "Room Reject Origin",
            memberBotIds: [bot.botId],
            coordinatorBotId: bot.botId,
          },
        } satisfies CommandEnvelope);
        expect(roomReceipt.outcome.kind).toBe("success");
        const roomVal = (
          roomReceipt.outcome as {
            readonly kind: "success";
            readonly value: {
              readonly room: {
                readonly roomId: RoomId;
                readonly conversationId: ConversationId;
              };
            };
          }
        ).value;
        const roomSendReceipt = yield* dispatch({
          requestId: RequestId.make("req-strict-room-send"),
          command: RoomSendMessageCommand,
          payload: {
            roomId: roomVal.room.roomId,
            text: "Establish room binding",
          },
        } satisfies CommandEnvelope);
        expect(roomSendReceipt.outcome.kind).toBe("success");
        const roomBind = yield* Effect.gen(function* () {
          const { commits } = yield* eventStore.subscribeExodusCommits;
          while (true) {
            const [row] = yield* sql<{ readonly bindingId: BindingId }>`
              SELECT b.binding_id AS bindingId
              FROM exodus_execution_bindings AS b
              JOIN exodus_room_messages AS m ON m.room_id = ${roomVal.room.roomId}
              WHERE b.conversation_id = ${roomVal.room.conversationId}
                AND m.author_kind = 'bot'
                AND m.publication_status = 'committed'
              LIMIT 1
            `;
            if (row !== undefined) return row;
            yield* PubSub.take(commits);
          }
        }).pipe(
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: "20 seconds",
            orElse: () => Effect.die(new Error("Timed out waiting for Room binding & reply")),
          }),
        );
        expect(roomBind).toBeDefined();

        const swReceipt = yield* dispatch({
          requestId: RequestId.make("req-strict-switch-a"),
          expectedVersion: null,
          command: "segment.switchProject",
          payload: { botId: bot.botId, projectId: projA },
        } satisfies CommandEnvelope);
        expect(swReceipt.outcome.kind).toBe("success");
        const switched = decodeSwitchResult(
          (swReceipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        assert(switched.kind === "switched");

        const s1 = (yield* main.send({ botId: bot.botId, text: "Strict Main Run 1" })).result;
        const run1 = yield* awaitRunStatus(s1.threadId, s1.messageId, terminalStatuses);
        expect(run1.status).toBe("completed");

        const roomForkReceipt = yield* dispatch({
          requestId: RequestId.make("req-fork-room-origin"),
          command: ForkCreateNativeCommand,
          payload: {
            originConversationId: roomVal.room.conversationId,
            originBindingId: roomBind!.bindingId,
            originCutRunId: run1.id,
          },
        } satisfies CommandEnvelope);
        expect(roomForkReceipt.outcome.kind).toBe("success");
        expect(
          decodeCreateResult(
            (roomForkReceipt.outcome as { readonly kind: "success"; readonly value: unknown })
              .value,
          ).kind,
        ).toBe("room_fork_not_supported");

        // Cross-project native Fork guides explicit summary continuation with zero side effects.
        const crossReceipt = yield* dispatch({
          requestId: RequestId.make("req-fork-cross-guidance"),
          command: ForkCreateNativeCommand,
          payload: {
            originConversationId: switched.conversationId,
            originBindingId: switched.binding.bindingId,
            originCutRunId: run1.id,
            targetProjectId: projB,
          },
        } satisfies CommandEnvelope);
        expect(crossReceipt.outcome.kind).toBe("success");
        expect(
          decodeCreateResult(
            (crossReceipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
          ),
        ).toMatchObject({
          kind: "cross_project_requires_summary_continuation",
          suggestedCommand: ForkCreateSummaryContinuationCommand,
        });

        // Start Run 2 and hold it running; planning a native Fork from settled Run 1 fails closed.
        const s2 = (yield* main.send({ botId: bot.botId, text: "Strict Main Run 2 active" }))
          .result;
        yield* run2Gate.reached;
        const threadsBeforePlanFail = (yield* sql<{ readonly threadId: ThreadId }>`
            SELECT thread_id AS threadId FROM exodus_threads
          `).length;
        const requestsBeforePlanFail = pi.endpoint.requestCount;
        const invalidCut = {
          requestId: RequestId.make("req-strict-plan-fail-active"),
          command: ForkCreateNativeCommand,
          payload: {
            originConversationId: switched.conversationId,
            originBindingId: switched.binding.bindingId,
            originCutRunId: run1.id,
          },
        } satisfies CommandEnvelope;
        const planFailed = yield* main.dispatch(invalidCut);
        expect(planFailed.outcome.kind).toBe("success");
        expect(
          decodeCreateResult(
            (planFailed.outcome as { readonly kind: "success"; readonly value: unknown }).value,
          ),
        ).toEqual({
          kind: "native_fork_unavailable",
          originConversationId: switched.conversationId,
          originBindingId: switched.binding.bindingId,
          originProjectId: projA,
          suggestedCommand: ForkCreateSummaryContinuationCommand,
          message: expect.any(String),
        });
        expect(yield* main.dispatch(invalidCut)).toEqual(planFailed);
        expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
        expect(
          (yield* timeline.readRuler({ conversationId: switched.conversationId })).anchors.filter(
            (anchor) => anchor.kind === "fork_cut_point",
          ),
        ).toEqual([]);
        expect(pi.endpoint.requestCount).toBe(requestsBeforePlanFail);
        expect(
          (yield* sql<{ readonly threadId: ThreadId }>`
              SELECT thread_id AS threadId FROM exodus_threads
            `).length,
        ).toBe(threadsBeforePlanFail);

        yield* run2Gate.release;
        const run2 = yield* awaitRunStatus(s2.threadId, s2.messageId, terminalStatuses);
        expect(run2.status).toBe("completed");
        const s3 = (yield* main.send({ botId: bot.botId, text: "Strict Main Run 3 completed" }))
          .result;
        const run3 = yield* awaitRunStatus(s3.threadId, s3.messageId, terminalStatuses);
        expect(run3.status).toBe("completed");

        // Runtime failure: create native Fork from settled Run 2, corrupt Pi session JSONL before first Fork turn.
        const activeForkReceipt = yield* dispatch({
          requestId: RequestId.make("req-strict-runtime-fail-fork"),
          command: ForkCreateNativeCommand,
          payload: {
            originConversationId: switched.conversationId,
            originBindingId: switched.binding.bindingId,
            originCutRunId: run2.id,
            title: "Runtime failure fork",
          },
        } satisfies CommandEnvelope);
        expect(activeForkReceipt.outcome.kind).toBe("success");
        const activeFork = decodeCreateResult(
          (activeForkReceipt.outcome as { readonly kind: "success"; readonly value: unknown })
            .value,
        );
        assert(activeFork.kind === "created");
        expect(activeFork.fork.status).toBe("pending_native_fork");

        const forkProjection = yield* projectionReads.getThreadProjection(activeFork.fork.threadId);
        const parentSessionPath =
          forkProjection.contextTransfers[0]?.basePoint?.providerThreadRef?.nativeId;
        expect(parentSessionPath).toEqual(expect.any(String));
        yield* fs.writeFileString(parentSessionPath!, "corrupted-native-session\n");

        const subscribe = yield* makeProjectionSubscription();
        const synchronized = yield* Deferred.make<void>();
        const notifications = yield* eventStore.subscribeExodusCommits;
        const subscriber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) =>
            item.kind === "synchronized" ? Deferred.succeed(synchronized, undefined) : Effect.void,
          ),
          Stream.filter((item) => item.kind === "snapshot_required"),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(synchronized);
        const beforeFailure = yield* eventStore.latestExodusSequence;
        const requestsBeforeRuntimeFail = pi.endpoint.requestCount;
        const forkSendReceipt = yield* dispatch({
          requestId: RequestId.make("req-strict-runtime-fail-send"),
          command: ForkSendMessageCommand,
          payload: {
            forkConversationId: activeFork.fork.forkConversationId,
            text: "Must fail before hitting model",
          },
        } satisfies CommandEnvelope);
        expect(forkSendReceipt.outcome).toEqual({ kind: "success", value: expect.anything() });
        const forkSendVal = decodeSendResult(
          (forkSendReceipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        assert(forkSendVal.kind === "accepted");
        const failedForkRun = yield* awaitRunStatus(
          activeFork.fork.threadId,
          forkSendVal.messageId,
          terminalStatuses,
        );
        expect(failedForkRun.status).toBe("failed");
        expect(pi.endpoint.requestCount).toBe(requestsBeforeRuntimeFail);
        const afterFailProj = yield* projectionReads.getThreadProjection(activeFork.fork.threadId);
        expect(afterFailProj.contextHandoffs).toEqual([]);
        expect(afterFailProj.contextTransfers).toMatchObject([
          { status: "failed", resolution: null },
        ]);
        expect(
          yield* sql`
          SELECT f.status, b.status AS binding_status, b.invalidation_reason
          FROM exodus_forks AS f JOIN exodus_execution_bindings AS b ON b.binding_id = f.binding_id
          WHERE f.fork_conversation_id = ${activeFork.fork.forkConversationId}
        `,
        ).toEqual([
          {
            status: "failed",
            binding_status: "invalidated",
            invalidation_reason: "native_fork_failed",
          },
        ]);
        yield* PubSub.take(notifications.commits).pipe(Effect.timeout("5 seconds"));
        // The binding change invalidates queue visibility. Subscribers must
        // resnapshot before they can consume any later changes.
        expect(yield* Fiber.join(subscriber).pipe(Effect.timeout("5 seconds"))).toEqual([
          { kind: "snapshot_required", reason: "gap" },
        ]);
        const pages = yield* subscribe({ after: null }).pipe(
          Stream.takeUntil((item) => item.kind === "snapshot" && item.last),
          Stream.runCollect,
          Effect.timeout("5 seconds"),
        );
        const snapshots = pages.flatMap((item) =>
          item.kind === "snapshot" ? [item.snapshot] : [],
        );
        expect(snapshots.flatMap((page) => page.bindings)).toContainEqual(
          expect.objectContaining({
            bindingId: activeFork.binding.bindingId,
            status: "invalidated",
            invalidationReason: "native_fork_failed",
          }),
        );
        expect(snapshots.flatMap((page) => page.forks ?? [])).toContainEqual(
          expect.objectContaining({
            forkConversationId: activeFork.fork.forkConversationId,
            status: "failed",
          }),
        );
        const failureEvents = yield* eventStore.readExodusEventsPage({
          afterSequence: beforeFailure,
          throughSequence: yield* eventStore.latestExodusSequence,
          limit: 20,
        });
        expect(
          failureEvents.flatMap(({ event: { change } }) => {
            if (change.kind !== "upsert") return [];
            const { entity } = change;
            return (entity.entity === "fork" &&
              entity.value.forkConversationId === activeFork.fork.forkConversationId) ||
              (entity.entity === "binding" &&
                entity.value.bindingId === activeFork.binding.bindingId)
              ? [entity]
              : [];
          }),
        ).toEqual([
          expect.objectContaining({
            entity: "binding",
            value: expect.objectContaining({
              status: "invalidated",
              invalidationReason: "native_fork_failed",
            }),
          }),
          expect.objectContaining({
            entity: "fork",
            value: expect.objectContaining({ status: "failed" }),
          }),
        ]);

        const failureRuler = yield* timeline.readRuler({ conversationId: switched.conversationId });
        expect(failureRuler.anchors).toContainEqual(
          expect.objectContaining({
            kind: "fork_cut_point",
            forkConversationId: activeFork.fork.forkConversationId,
            status: "failed",
          }),
        );
        const reconciledState = yield* forks.getFork(activeFork.fork.forkConversationId);
        expect(reconciledState?.fork.status).toBe("failed");
        expect(reconciledState?.binding.status).toBe("invalidated");
        const followUp = yield* dispatch({
          requestId: RequestId.make("req-strict-runtime-fail-retry"),
          command: ForkSendMessageCommand,
          payload: {
            forkConversationId: activeFork.fork.forkConversationId,
            text: "Subsequent turn on failed fork",
          },
        } satisfies CommandEnvelope);
        expect(followUp.outcome).toEqual({
          kind: "error",
          error: { _tag: "target_invalidated" },
        });
      }).pipe(Effect.provide(productionPiLayer(pi, { provider: makeDualModelProvider(pi) })));
    }).pipe(Effect.provide(piTestServices)),
);

it.live(
  "delivers authorized summary-continuation compactions and explicit project_file sources across scopes, drops revoked or tombstoned sources before prompt construction, and enforces target grant revocation",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({
        replies: [
          { chunks: [{ text: "Personal baseline reply." }] },
          { chunks: [{ text: "PROJECT_A_SECRET_REPLY_TOKEN" }] },
          { chunks: [{ text: "Project B filtered explicit-file reply." }] },
          { chunks: [{ text: "Project B summary continuation reply." }] },
          { chunks: [{ text: "Post-tombstone continuation reply." }] },
          { chunks: [{ text: "Same-project references read." }] },
          { chunks: [{ text: "Personal fork while Project A is granted." }] },
          { chunks: [{ text: "Personal fork survives grant revocation." }] },
        ],
      });
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projADir = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "fork-cont-a-",
      });
      const projBDir = yield* fs.makeTempDirectoryScoped({
        directory: "/tmp",
        prefix: "fork-cont-b-",
      });
      const specPath = path.join(projBDir, "design-notes.md");
      const removedPath = path.join(projBDir, "removed-notes.md");
      const specBody = "PROJECT_B_FILE_BODY_AUTHORIZED";
      const removedBody = "PROJECT_B_REMOVED_BODY_MUST_NOT_LEAK";
      yield* fs.writeFileString(specPath, specBody);
      yield* fs.writeFileString(removedPath, removedBody);

      yield* Effect.gen(function* () {
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 2 }).pipe(Effect.forkScoped);
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const bots = yield* BotService;
        const main = yield* MainService;
        const projects = yield* ProjectService;
        const sql = yield* SqlClient.SqlClient;

        const projA = ProjectId.make("cont-project-a");
        const projB = ProjectId.make("cont-project-b");
        for (const [projectId, workspaceRoot, title] of [
          [projA, projADir, "Cont Project A"],
          [projB, projBDir, "Cont Project B"],
        ] as const) {
          yield* projects.create({
            commandId: CommandId.make(`create-${projectId}`),
            projectId,
            workspaceRoot,
            title,
          });
        }

        const { bot } = yield* bots.createBot({
          name: "Continuation Analyst",
          identityColor: "green",
          defaultModel: {
            instanceId: pi.instanceId,
            model: "local-contract/baseline",
            effort: "off",
          },
        });
        yield* dispatch({
          requestId: RequestId.make("req-cont-grant-a"),
          expectedVersion: null,
          command: GrantBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projA,
            reason: "Grant A only initially",
          },
        } satisfies CommandEnvelope);

        // Turn in Personal segment first to establish clean bot_private compaction origin.
        const personalSend = (yield* main.send({ botId: bot.botId, text: "PERSONAL_ORIGIN_FACT" }))
          .result;
        const personalRun = yield* awaitRunStatus(
          personalSend.threadId,
          personalSend.messageId,
          terminalStatuses,
        );
        expect(personalRun.status).toBe("completed");
        const personalSource = {
          sourceId: mainMessageSourceId(personalSend.messageId),
          revision: Revision.make(1),
        };
        const compPersonalSafe = yield* insertCompactionRecordInTx(sql, {
          compactionId: CompactionId.make("comp-personal-safe-e2e"),
          conversationId: personalSend.conversationId,
          bindingId: personalSend.bindingId,
          threadId: personalSend.threadId,
          settledRunId: personalRun.id,
          providerThreadId: ProviderThreadId.make("pi-personal-thread"),
          sessionFile: null,
          piEntryId: "pi-entry-personal",
          firstKeptEntryId: null,
          summaryText: "PERSONAL_COMPACTION_SAFE_SUMMARY",
          coveredRunOrdinalFrom: 1,
          coveredRunOrdinalTo: 1,
          constituentSources: [personalSource],
          beforeTokenCount: 1500,
          afterTokenCount: 120,
          createdAt: DateTime.formatIso(yield* DateTime.now),
        });

        // A registered local project is readable by default; an explicit denial wins.
        const deniedB = yield* dispatch({
          requestId: RequestId.make("req-cont-deny-b"),
          expectedVersion: null,
          command: RevokeBotProjectCommand,
          payload: { botId: bot.botId, projectId: projB, reason: "Deny B for continuation" },
        } satisfies CommandEnvelope);
        expect(deniedB.outcome.kind).toBe("success");
        const deniedCont = yield* dispatch({
          requestId: RequestId.make("req-cont-denied-b"),
          command: ForkCreateSummaryContinuationCommand,
          payload: {
            originConversationId: personalSend.conversationId,
            originBindingId: personalSend.bindingId,
            targetProjectId: projB,
          },
        } satisfies CommandEnvelope);
        expect(deniedCont.outcome.kind).toBe("success");
        expect(
          decodeCreateResult(
            (deniedCont.outcome as { readonly kind: "success"; readonly value: unknown }).value,
          ),
        ).toMatchObject({ kind: "project_grant_required", projectId: projB });

        // Grant Project B and switch Main to Project A to build a mixed Project A compaction.
        yield* dispatch({
          requestId: RequestId.make("req-cont-grant-b"),
          expectedVersion: Revision.make(2),
          command: GrantBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projB,
            reason: "Grant B for continuation",
          },
        } satisfies CommandEnvelope);

        const personalState = yield* main.getState(bot.botId);
        const swAReceipt = yield* dispatch({
          requestId: RequestId.make("req-cont-switch-a"),
          expectedVersion: personalState?.binding?.version ?? null,
          command: "segment.switchProject",
          payload: { botId: bot.botId, projectId: projA },
        } satisfies CommandEnvelope);
        expect(swAReceipt.outcome).toMatchObject({ kind: "success" });
        const projASegment = decodeSwitchResult(
          (swAReceipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        assert(projASegment.kind === "switched");

        const sendA = (yield* main.send({ botId: bot.botId, text: "PROJECT_A_ORIGIN_PROMPT" }))
          .result;
        const runA = yield* awaitRunStatus(sendA.threadId, sendA.messageId, terminalStatuses);
        expect(runA.status).toBe("completed");
        const [replyA] = yield* sql<{ readonly message_id: string }>`
          SELECT message_id FROM exodus_messages
          WHERE thread_id = ${sendA.threadId} AND run_id = ${runA.id}
            AND role = 'assistant' AND streaming = 0
        `;
        assert(replyA !== undefined);
        const projectReplyId = mainReplySourceId(MessageId.make(replyA.message_id));
        expect(
          yield* sql`
          SELECT owner_kind, owner_id, author_kind, author_bot_id, revision, digest, publication_status
          FROM exodus_source_refs WHERE source_id = ${projectReplyId}
        `,
        ).toEqual([
          {
            owner_kind: "project",
            owner_id: projA,
            author_kind: "bot",
            author_bot_id: bot.botId,
            revision: 1,
            digest: mainMessageDigest("PROJECT_A_SECRET_REPLY_TOKEN"),
            publication_status: "committed",
          },
        ]);
        const projectReferencesA = [
          { sourceId: mainMessageSourceId(sendA.messageId), revision: Revision.make(1) },
          { sourceId: projectReplyId, revision: Revision.make(1) },
        ] as const;
        const expectNoProjectA = (body: unknown) => {
          const request = JSON.stringify(body);
          expect(request).not.toContain("PROJECT_A_ORIGIN_PROMPT");
          expect(request).not.toContain("PROJECT_A_SECRET_REPLY_TOKEN");
        };

        const projASecretPath = path.join(projADir, "secret-a.md");
        const projASecretBody = "PROJECT_A_SECRET_FILE";
        yield* fs.writeFileString(projASecretPath, projASecretBody);
        const projAReplySourceId = SourceId.make("src-proj-a-reply-e2e");
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at
          ) VALUES (
            ${projAReplySourceId}, 'project', ${projA}, 'project_file', ${projA}, 'secret-a.md',
            'user', NULL, 1, ${sha256Hex(projASecretBody)}, 'committed', ${nowIso}
          )
        `;
        const compProjAMixed = yield* insertCompactionRecordInTx(sql, {
          compactionId: CompactionId.make("comp-proj-a-mixed-e2e"),
          conversationId: sendA.conversationId,
          bindingId: sendA.bindingId,
          threadId: sendA.threadId,
          settledRunId: runA.id,
          providerThreadId: ProviderThreadId.make("pi-proj-a-thread"),
          sessionFile: null,
          piEntryId: "pi-entry-mixed-a",
          firstKeptEntryId: null,
          summaryText: "PROJECT_A_MIXED_SUMMARY_MUST_NEVER_LEAK",
          coveredRunOrdinalFrom: 1,
          coveredRunOrdinalTo: 1,
          constituentSources: [
            personalSource,
            { sourceId: projAReplySourceId, revision: Revision.make(1) },
          ],
          beforeTokenCount: 2000,
          afterTokenCount: 250,
          createdAt: nowIso,
        });

        const specSourceId = SourceId.make("src-proj-b-spec");
        const removedSourceId = SourceId.make("src-proj-b-removed");
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at
          ) VALUES
            (${specSourceId}, 'project', ${projB}, 'project_file', ${projB}, 'design-notes.md',
             'user', NULL, 1, ${sha256Hex(specBody)}, 'committed', ${nowIso}),
            (${removedSourceId}, 'project', ${projB}, 'project_file', ${projB}, 'removed-notes.md',
             'user', NULL, 1, ${sha256Hex(removedBody)}, 'committed', ${nowIso})
        `;

        // 1) Cross-project A -> B continuation: drops Project A mixed summary, carries valid Project B explicit file,
        // and drops removedSourceId after tombstone between creation and first Fork send.
        const mixedForkReceipt = yield* dispatch({
          requestId: RequestId.make("req-cont-a-to-b"),
          command: ForkCreateSummaryContinuationCommand,
          payload: {
            originConversationId: sendA.conversationId,
            originBindingId: sendA.bindingId,
            targetProjectId: projB,
            title: "Project B filtered continuation",
            confirmedCompactionId: compProjAMixed.compactionId,
            explicitSources: [
              { sourceId: specSourceId, revision: Revision.make(1) },
              { sourceId: removedSourceId, revision: Revision.make(1) },
            ],
          },
        } satisfies CommandEnvelope);
        expect(mixedForkReceipt.outcome.kind).toBe("success");
        const mixedFork = decodeCreateResult(
          (mixedForkReceipt.outcome as { readonly kind: "success"; readonly value: unknown }).value,
        );
        assert(mixedFork.kind === "created");
        expect(mixedFork.droppedMixedSummary).toBe(true);
        expect(mixedFork.summaryDroppedReason).toBe("fork_scope_denied");

        yield* sql`UPDATE exodus_source_refs SET deleted_at = created_at WHERE source_id = ${removedSourceId}`;
        const sendB1 = decodeSendResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-b-send-1"),
              command: ForkSendMessageCommand,
              payload: {
                forkConversationId: mixedFork.fork.forkConversationId,
                text: "Inspect design-notes in Project B.",
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        assert(sendB1.kind === "accepted");
        expect(
          (yield* awaitRunStatus(mixedFork.fork.threadId, sendB1.messageId, terminalStatuses))
            .status,
        ).toBe("completed");
        const reqB1 = JSON.stringify(pi.endpoint.requests[2]?.body);
        expect(reqB1).toContain(specBody);
        expect(reqB1).not.toContain(removedBody);
        expect(reqB1).not.toContain("PROJECT_A_MIXED_SUMMARY_MUST_NEVER_LEAK");
        expect(reqB1).not.toContain("PROJECT_A_SECRET_REPLY_TOKEN");

        // 2) Clean Personal -> Project B continuation delivers compaction summary + per-message explicit source.
        const cleanCont = decodeCreateResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-personal-to-b"),
              command: ForkCreateSummaryContinuationCommand,
              payload: {
                originConversationId: personalSend.conversationId,
                originBindingId: personalSend.bindingId,
                targetProjectId: projB,
                title: "Clean summary into B",
                confirmedCompactionId: compPersonalSafe.compactionId,
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        assert(cleanCont.kind === "created");
        expect(cleanCont.droppedMixedSummary).toBe(false);
        expect(cleanCont.summaryDroppedReason).toBeNull();

        const sendB2 = decodeSendResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-b-send-2"),
              command: ForkSendMessageCommand,
              payload: {
                forkConversationId: cleanCont.fork.forkConversationId,
                text: "Use authorized summary and explicit file.",
                explicitSources: [
                  { sourceId: specSourceId, revision: Revision.make(1) },
                  ...projectReferencesA,
                ],
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        assert(sendB2.kind === "accepted");
        const runB2 = yield* awaitRunStatus(
          cleanCont.fork.threadId,
          sendB2.messageId,
          terminalStatuses,
        );
        expect(runB2.status).toBe("completed");
        const reqB2 = JSON.stringify(pi.endpoint.requests[3]?.body);
        expect(reqB2).toContain("PERSONAL_COMPACTION_SAFE_SUMMARY");
        expect(reqB2).toContain(specBody);
        expectNoProjectA(reqB2);
        expect(yield* readHandoffEvidenceByBinding(sql, cleanCont.binding.bindingId)).toMatchObject(
          [
            {
              targetRunId: runB2.id,
              droppedMixedSummary: false,
              deliveredAt: expect.any(String),
            },
          ],
        );

        // 3) Tombstoning a compaction constituent before first send drops summary at turn start.
        const gatedCont = decodeCreateResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-tombstone-summary"),
              command: ForkCreateSummaryContinuationCommand,
              payload: {
                originConversationId: personalSend.conversationId,
                originBindingId: personalSend.bindingId,
                targetProjectId: projB,
                title: "Tombstone recheck fork",
                confirmedCompactionId: compPersonalSafe.compactionId,
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        assert(gatedCont.kind === "created");
        expect(gatedCont.droppedMixedSummary).toBe(false);
        yield* sql`UPDATE exodus_source_refs SET deleted_at = created_at WHERE source_id = ${personalSource.sourceId}`;

        const sendB3 = decodeSendResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-b-send-3"),
              command: ForkSendMessageCommand,
              payload: {
                forkConversationId: gatedCont.fork.forkConversationId,
                text: "Proceed after constituent tombstone.",
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        assert(sendB3.kind === "accepted");
        const runB3 = yield* awaitRunStatus(
          gatedCont.fork.threadId,
          sendB3.messageId,
          terminalStatuses,
        );
        expect(runB3.status).toBe("completed");
        expect(JSON.stringify(pi.endpoint.requests[4]?.body)).not.toContain(
          "PERSONAL_COMPACTION_SAFE_SUMMARY",
        );
        expect(yield* readHandoffEvidenceByBinding(sql, gatedCont.binding.bindingId)).toMatchObject(
          [
            {
              targetRunId: runB3.id,
              droppedMixedSummary: true,
              summaryDroppedReason: "unverified_handoff_source",
            },
          ],
        );

        // 4) Revoking Project B stops Project B Fork sends while Personal Fork still works.
        const personalCont = decodeCreateResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-personal-null"),
              command: ForkCreateSummaryContinuationCommand,
              payload: {
                originConversationId: personalSend.conversationId,
                originBindingId: personalSend.bindingId,
                targetProjectId: null,
                title: "Personal fork",
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        assert(personalCont.kind === "created");

        const forks = yield* ForkService;
        const scopedA = yield* forks.createSummaryContinuation({
          originConversationId: personalSend.conversationId,
          originBindingId: personalSend.bindingId,
          targetProjectId: projA,
          confirmedCompactionId: null,
        });
        assert(scopedA.result.kind === "created");
        const sendScopedA = yield* forks.sendMessage({
          forkConversationId: scopedA.result.fork.forkConversationId,
          text: "Check access within Project A.",
          explicitSources: projectReferencesA,
        });
        assert(sendScopedA.result.kind === "accepted");
        expect(
          (yield* awaitRunStatus(
            scopedA.result.fork.threadId,
            sendScopedA.result.messageId,
            terminalStatuses,
          )).status,
        ).toBe("completed");
        const scopedBody = JSON.stringify(pi.endpoint.requests[5]?.body);
        expect(scopedBody).toContain("PROJECT_A_ORIGIN_PROMPT");
        expect(scopedBody).toContain("PROJECT_A_SECRET_REPLY_TOKEN");

        const personalBeforeRevocation = yield* forks.sendMessage({
          forkConversationId: personalCont.fork.forkConversationId,
          text: "Check Personal scope while A is granted.",
          explicitSources: projectReferencesA,
        });
        assert(personalBeforeRevocation.result.kind === "accepted");
        expect(
          (yield* awaitRunStatus(
            personalCont.fork.threadId,
            personalBeforeRevocation.result.messageId,
            terminalStatuses,
          )).status,
        ).toBe("completed");
        expectNoProjectA(pi.endpoint.requests[6]?.body);

        const revokeA = yield* dispatch({
          requestId: RequestId.make("req-cont-revoke-a"),
          expectedVersion: Revision.make(1),
          command: RevokeBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projA,
            reason: "Revoke A access",
          },
        });
        expect(revokeA.outcome.kind).toBe("success");
        const requestsBeforeBlockedA = pi.endpoint.requestCount;
        const blockedA = yield* forks.sendMessage({
          forkConversationId: scopedA.result.fork.forkConversationId,
          text: "Check Project A references after revocation.",
          explicitSources: projectReferencesA,
        });
        expect(blockedA.result).toMatchObject({ kind: "project_grant_required", projectId: projA });
        const foreignConclusion = yield* Effect.flip(
          forks.bringBackConclusion({
            forkConversationId: personalCont.fork.forkConversationId,
            citedSource: projectReferencesA[1],
          }),
        );
        expect(foreignConclusion.reason).toBe("permission_denied");
        expect(pi.endpoint.requestCount).toBe(requestsBeforeBlockedA);

        const revokeB = yield* dispatch({
          requestId: RequestId.make("req-cont-revoke-b"),
          expectedVersion: Revision.make(3),
          command: RevokeBotProjectCommand,
          payload: {
            botId: bot.botId,
            projectId: projB,
            reason: "Revoke B access",
          },
        } satisfies CommandEnvelope);
        expect(revokeB.outcome.kind).toBe("success");

        const requestsBeforeBlockedB = pi.endpoint.requestCount;
        const blockedB = decodeSendResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-send-after-revoke"),
              command: ForkSendMessageCommand,
              payload: {
                forkConversationId: cleanCont.fork.forkConversationId,
                text: "Blocked after revocation",
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        expect(blockedB).toMatchObject({ kind: "project_grant_required", projectId: projB });
        expect(pi.endpoint.requestCount).toBe(requestsBeforeBlockedB);

        const personalTurn = decodeSendResult(
          (
            (yield* dispatch({
              requestId: RequestId.make("req-cont-send-personal-ok"),
              command: ForkSendMessageCommand,
              payload: {
                forkConversationId: personalCont.fork.forkConversationId,
                text: "Personal fork works independently.",
                explicitSources: projectReferencesA,
              },
            } satisfies CommandEnvelope)).outcome as {
              readonly kind: "success";
              readonly value: unknown;
            }
          ).value,
        );
        assert(personalTurn.kind === "accepted");
        expect(
          (yield* awaitRunStatus(
            personalCont.fork.threadId,
            personalTurn.messageId,
            terminalStatuses,
          )).status,
        ).toBe("completed");
        expectNoProjectA(pi.endpoint.requests[7]?.body);
      }).pipe(Effect.provide(productionPiLayer(pi, { provider: makeDualModelProvider(pi) })));
    }).pipe(Effect.provide(piTestServices)),
);
