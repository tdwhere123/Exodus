import { InternalCommandWrites } from "../../../src/execution/engine/commands/router/commandWrites.ts";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ThreadId,
  BindingId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { GrantBotProjectCommand, RevokeBotProjectCommand } from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as EffectWorker from "../../../src/execution/engine/effects/EffectWorker.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices } from "../../testkit/pi/piTestHarness.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { recordScheduledObservationInTx } from "../../../src/automation/delivery/webhookObservation.ts";

it.live("retains webhook facts without dispatching to a Bot whose execution grant is absent", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: [
        {
          chunks: [{ text: "Observed." }],
        },
      ],
    });
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const work = yield* WorkService;
      const execution = makeObservationExecution({
        work,
      });
      const bots = yield* BotService;
      const projects = yield* ProjectService;
      const orchestrator = yield* InternalCommandWrites;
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
      const changeGrant = <
        K extends typeof GrantBotProjectCommand | typeof RevokeBotProjectCommand,
      >(
        command: K,
        expectedVersion: CommandEnvelope<K>["expectedVersion"],
      ) =>
        Effect.flatMap(makeCommandDispatch(operatorPrincipal), (dispatch) =>
          dispatch(
            command === GrantBotProjectCommand
              ? {
                  requestId: RequestId.make(command),
                  command: GrantBotProjectCommand,
                  expectedVersion: expectedVersion as null,
                  payload: {
                    botId: bot.botId,
                    projectId,
                    reason: "Observation fixture",
                  },
                }
              : {
                  requestId: RequestId.make(command),
                  command: RevokeBotProjectCommand,
                  expectedVersion: expectedVersion as Revision,
                  payload: {
                    botId: bot.botId,
                    projectId,
                    reason: "Observation fixture",
                  },
                },
          ),
        );
      expect((yield* changeGrant(GrantBotProjectCommand, null)).outcome.kind).toBe("success");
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
      yield* orchestrator({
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
        executorKind: "bot_worker",
        responsibleBotId: bot.botId,
        targetProjectId: projectId,
        workflowName: null,
        creatorKind: "user",
        grantId: null,
        grantRevision: null,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect webhook changes",
          params: {},
          toolIds: [],
          audience: { kind: "bot_private", botId: bot.botId },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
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
      yield* record("first");
      yield* execution.drain();
      expect(
        yield* sql`
        SELECT status FROM exodus_observation_deliveries WHERE channel = 'worker_execution'
      `,
      ).toEqual([{ status: "denied_auth" }]);
      expect(pi.endpoint.requestCount).toBe(0);
      expect((yield* changeGrant(RevokeBotProjectCommand, Revision.make(1))).outcome.kind).toBe(
        "success",
      );
      yield* record("revoked");
      yield* execution.drain();
      expect(pi.endpoint.requestCount).toBe(0);
      expect(
        yield* sql`SELECT status FROM exodus_observation_deliveries WHERE channel = 'worker_execution' ORDER BY rowid`,
      ).toEqual([{ status: "denied_auth" }, { status: "denied_auth" }]);
      expect(yield* sql`SELECT event_id FROM exodus_observation_events`).toHaveLength(2);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);
