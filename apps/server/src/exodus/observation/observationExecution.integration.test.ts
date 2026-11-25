import { expect, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  GrantBotProjectCommand,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  RevokeBotProjectCommand,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestratorV2 } from "../../orchestration-v2/commands/Orchestrator.ts";
import * as EffectWorker from "../../orchestration-v2/effects/EffectWorker.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { makeCommandDispatch } from "../admission/CommandDispatch.ts";
import { BotService } from "../bots/BotService.ts";
import { MainService } from "../main/MainService.ts";
import { productionPiLayer } from "../testkit/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices } from "../testkit/piTestHarness.ts";
import { WorkService } from "../work/workService.ts";
import { makeObservationExecution } from "./observationExecution.ts";
import { createRuleInTx, createSubscriptionInTx } from "./observationStore.ts";
import { recordScheduledObservationInTx } from "./webhookObservation.ts";

const serialize = (body: unknown) => JSON.stringify(body);

it.live("admits a thin observation through Main and its native Pi send barrier", () =>
  Effect.gen(function* () {
    const receivedRequest = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      replies: [
        {
          chunks: [{ text: "Observed." }],
          beforeReply: () => {
            receivedRequest.resolve();
            return receivedRequest.promise;
          },
        },
      ],
    });
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const main = yield* MainService;
      const work = yield* WorkService;
      const execution = makeObservationExecution({
        main,
        work,
      });
      const bots = yield* BotService;
      const projects = yield* ProjectService;
      const orchestrator = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:observation-pi");
      const threadId = ThreadId.make("thread:observation-pi");
      const bindingId = BindingId.make("binding:observation-pi");
      const now = DateTime.formatIso(yield* DateTime.now);
      const model = "local-contract/baseline";
      yield* projects.create({
        commandId: CommandId.make("create-observation-project"),
        projectId,
        title: "Observation project",
        workspaceRoot: pi.cwd,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "Observer",
        identityColor: "green",
        defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
      });
      const changeGrant = (
        command: typeof GrantBotProjectCommand | typeof RevokeBotProjectCommand,
      ) =>
        Effect.flatMap(makeCommandDispatch(), (dispatch) =>
          dispatch({
            requestId: RequestId.make(command),
            command,
            expectedVersion: null,
            payload: {
              botId: bot.botId,
              projectId,
              reason: "Observation fixture",
              actor: { kind: "user" },
            },
          }),
        );
      expect((yield* changeGrant(GrantBotProjectCommand)).outcome.kind).toBe("success");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
          thread_id, status, version, created_at, updated_at
        ) VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main',
          1, ${projectId}, ${pi.cwd}, ${threadId}, 'valid', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_current_bindings (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
        VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 1, ${now})
      `;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-observation-thread"),
        threadId,
        projectId,
        title: "Observation Main",
        modelSelection: {
          instanceId: pi.instanceId,
          model,
          options: [{ id: "thinking", value: "off" }],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const subscriptionId = ObservationSubscriptionId.make("observation-pi");
      const subscription = yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind: "webhook",
        targetKey: "observation-pi",
        credentialScopeKey: projectId,
        filterDigest: "all",
        ownerKind: "project",
        ownerId: projectId,
        projectId,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      yield* createRuleInTx({
        ruleId: ObservationRuleId.make("observation-pi-rule"),
        subscriptionId,
        executorKind: "bot_conversation",
        responsibleBotId: bot.botId,
        targetConversationId: mainConversation.conversationId,
        targetProjectId: projectId,
        workflowName: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 10,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      const sentinel = "WEBHOOK_BODY_NOT_IN_MODEL_INPUT";
      const record = (dedupeKey: string) =>
        sql.withTransaction(
          recordScheduledObservationInTx({
            subscription,
            dedupeKey,
            now,
            occurredAt: now,
            relayReceivedAt: null,
            summaryTitle: "Scheduled webhook received",
            payload: { sentinel },
            group: "all",
          }),
        );
      const first = yield* record("first");
      yield* execution.drain();
      expect(
        yield* sql`
        SELECT status, reason FROM exodus_observation_deliveries WHERE channel = 'bot_wake'
      `,
      ).toEqual([{ status: "admitted", reason: null }]);
      yield* Effect.promise(() => receivedRequest.promise).pipe(Effect.timeout("20 seconds"));
      expect(pi.endpoint.requestCount).toBe(1);
      const request = serialize(pi.endpoint.requests[0]?.body);
      expect(request).toContain(first.event.sourceRef.sourceId);
      expect(request).toContain(first.event.eventId);
      expect(request).not.toContain(sentinel);
      expect((yield* changeGrant(RevokeBotProjectCommand)).outcome.kind).toBe("success");
      yield* record("revoked");
      yield* execution.drain();
      expect(pi.endpoint.requestCount).toBe(1);
      expect(
        yield* sql`SELECT status FROM exodus_observation_deliveries WHERE channel = 'bot_wake' ORDER BY rowid`,
      ).toEqual([{ status: "admitted" }, { status: "denied_auth" }]);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);
