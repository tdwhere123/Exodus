// @effect-diagnostics nodeBuiltinImport:off - check only the pinned local Pi executable.
import * as NodeFS from "node:fs";
import { assert, it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  mcpClientScopes,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import {
  AuthSessionId,
  ProjectId,
  EntityVersion,
  RequestId,
  type BotId,
  type ConversationId,
} from "@exodus/contracts/protocol/identity";
import { RichViewId } from "@exodus/contracts/content";
import { AutomationDraftDecisionResult } from "@exodus/contracts/automation";
import type { WorkflowRemoteReadApproval } from "@exodus/contracts/workflow";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { readCurrentMainBindingInTx } from "../../../src/conversation/main/mainStore.ts";
import { MainService } from "../../../src/conversation/main/MainService.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { prepareDraftData } from "../../../src/automation/rule/automationDraftSource.ts";
import {
  activateAutomationDraft,
  validateDraftOwner,
} from "../../../src/automation/rule/automationDraftActivation.ts";
import { makeObservationExecution } from "../../../src/automation/delivery/observationExecution.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { recordScheduledObservationInTx } from "../../../src/automation/delivery/webhookObservation.ts";
import { readSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { BotService } from "../../../src/bot/identity/BotService.ts";
import {
  BotHostGrants,
  layer as hostGrantsLayer,
} from "../../../src/access/project-grants/BotHostGrants.ts";
import { putInboundPeerWorkerGrant } from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import * as HostResources from "../../../src/host/perception/telemetry/HostResources.ts";
import { layerTest as workflowSettings } from "../../../src/host/settings/serverSettings.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../../src/host/connection/peer/PeerMcpClient.ts";
import { canonicalJsonDigest } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import { compileWorkflowPlan } from "../../../src/workflow/definition/plan.ts";
import * as WorkflowForge from "../../../src/workflow/observation/WorkflowForge.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { Workflows } from "../../../src/workflow/run/Workflows.ts";
import { startHumanWorkflow } from "../../../src/workflow/run/humanWorkflowStart.ts";
import * as WorkflowAgentThreads from "../../../src/workflow/step/WorkflowAgentThreads.ts";
import { reconcileRemoteWorkers } from "../../../src/work/remote/remoteWorkerDriver.ts";
import { RemoteLeaseView } from "../../../src/work/remote/remoteLease.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
} from "../../host/connection/peer/PeerLinks.testkit.ts";
import { productionPiLayer } from "../execution/executionRuntime.testkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";
import { makeRemotePiHost, waitUntil } from "./remotePiHost.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);
const projectId = ProjectId.make("reviewed-read-fixture");
const human = verifyHumanOperatePrincipal({
  sessionId: "reviewed-remote-owner",
  subject: "owner",
  scopes: [AuthAccessWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;

const encodeDecision = Schema.encodeEffect(Schema.toCodecJson(AutomationDraftDecisionResult));
const decodeDecision = Schema.decodeUnknownEffect(AutomationDraftDecisionResult);

// The synthetic fixture uses real command admission/approval persistence before
// recording a clock occurrence through the production sink; no external scheduler.
const approveReadSchedule = Effect.fn("ReviewedRemoteFixture.approve")(function* (
  owner: { readonly botId: BotId; readonly conversationId: ConversationId },
  approval: WorkflowRemoteReadApproval,
) {
  const binding = yield* waitUntil(readCurrentMainBindingInTx(owner.conversationId));
  const auth = yield* SourceAuthorization;
  const caller = yield* auth.readLiveCallerByThread(binding.threadId);
  if (!caller || caller.projectId !== null)
    return yield* Effect.die("Missing personal Main binding");
  const review = { ...approval, maxCostUnitsPerHour: 100 };
  const draft = yield* prepareDraftData(
    {
      title: "Reviewed read-only fixture",
      trigger: { kind: "schedule", schedule: { type: "interval", everyMs: 60_000 } },
      maxRunsPerHour: 5,
      execution: {
        kind: "workflow",
        proposal: {
          viewId: RichViewId.make("reviewed-plan-fixture"),
          sourceVersion: EntityVersion.make(1),
          proposalDigest: approval.planDigest,
        },
        remoteRead: { target: review.target, maxCostUnitsPerHour: review.maxCostUnitsPerHour },
      },
    },
    caller,
  );
  const proposal = {
    ...draft,
    ref: {
      viewId: RichViewId.make("reviewed-automation-fixture"),
      sourceVersion: EntityVersion.make(1),
      proposalDigest: canonicalJsonDigest(draft),
    },
  };
  const requestId = RequestId.make(
    "reviewed-schedule-fixture:" + canonicalJsonDigest(proposal.ref),
  );
  const registered = {
    workflow: "reviewed-read",
    version: 1,
    planDigest: approval.planDigest,
    registered: true,
    changed: true,
    problems: [],
  };
  const sql = yield* SqlClient.SqlClient;
  const refused = yield* sql
    .withTransaction(activateAutomationDraft(proposal, requestId, auth, undefined, registered, 1))
    .pipe(Effect.result);
  assert.equal(refused._tag, "Failure");
  const mismatched = yield* sql
    .withTransaction(
      activateAutomationDraft(proposal, requestId, auth, undefined, registered, 1, {
        review: { ...review, maxCostUnitsPerHour: 200 },
        sessionId: human.sessionId,
      }),
    )
    .pipe(Effect.result);
  assert.equal(mismatched._tag, "Failure");
  assert.deepEqual(yield* sql`SELECT rule_id FROM exodus_observation_rules`, []);
  const receipt = yield* (yield* CommandAdmission).admitInternal<AutomationDraftDecisionResult>(
    {
      command: "automation.draft.decide",
      requestId,
      payload: {
        ref: proposal.ref,
        approve: true,
        remoteReadReview: review,
        reviewedBySessionId: human.sessionId,
      },
      encodeValue: encodeDecision,
    },
    activateAutomationDraft(proposal, requestId, auth, undefined, registered, 1, {
      review,
      sessionId: human.sessionId,
    }).pipe(
      Effect.mapError(() => ({ _tag: "target_invalidated" as const })),
      Effect.map((value) => ({ value, changes: [], effects: [] })),
    ),
    validateDraftOwner(proposal, auth),
  );
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
  const decision = yield* decodeDecision(receipt.outcome.value);
  if (decision.status !== "active") return yield* Effect.die("Expected approved schedule");
  return decision;
});

const dispatchReadOccurrence = Effect.fn("ReviewedRemoteFixture.dispatch")(function* (
  decision: Extract<AutomationDraftDecisionResult, { readonly status: "active" }>,
  workflows: Workflows["Service"],
  key: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const sub = yield* readSubscriptionInTx(decision.subscriptionId);
  if (!sub) return yield* Effect.die("Missing approved schedule");
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql.withTransaction(
    recordScheduledObservationInTx({
      subscription: sub,
      dedupeKey: key,
      now,
      occurredAt: now,
      relayReceivedAt: null,
      summaryTitle: "Clock fixture",
      payload: {},
      group: "all",
    }),
  );
  yield* drainAutomationFeed();
  const [delivery] = yield* sql<{ readonly deliveryId: string }>`
    SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
    WHERE rule_id = ${decision.ruleId} AND status = 'pending'
      AND channel = 'deterministic_execution' ORDER BY created_at DESC LIMIT 1
  `;
  if (!delivery) return yield* Effect.die("Missing pending deterministic delivery");
  yield* makeObservationExecution({ workflows })
    .dispatch(delivery.deliveryId)
    .pipe(Effect.provide(workflowSettings()));
  return yield* sql<{
    readonly status: string;
    readonly reason: string | null;
    readonly runId: string | null;
  }>`
    SELECT status, reason, execution_ref AS runId FROM exodus_observation_deliveries
    WHERE delivery_id = ${delivery.deliveryId}
  `;
});

it.live.each([false, true])(
  "retains reviewed remote read receipts across a lost accept and blocks unconfirmed schedule cost (schedule=%s)",
  (scheduled) =>
    Effect.scoped(
      Effect.gen(function* () {
        const controllerPi = yield* makePiTestHarness({
          modelOptions: { cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
        });
        const receiverPi = yield* makePiTestHarness({
          modelOptions: { cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
          replies: [
            {
              chunks: [
                {
                  toolCalls: [
                    { id: "read-fixture", name: "read", arguments: { path: "review.txt" } },
                  ],
                },
              ],
            },
            { chunks: [{ text: "The reviewed fixture is available." }] },
          ],
        });
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(receiverPi.cwd + "/review.txt", "A synthetic read-only fixture.");
        const receiver = yield* makeRemotePiHost(receiverPi);

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const { bot, mainConversation } = yield* (yield* BotService).createBot({
            name: "Reviewed Work",
            identityColor: "sage",
            defaultModel: {
              instanceId: controllerPi.instanceId,
              model: controllerPi.model,
              effort: "off",
            },
          });
          const linked = yield* Layer.build(
            layerLinkingEnvironment(
              descriptorOf("reviewed-controller", "Reviewed controller"),
              undefined,
              Layer.succeed(SqlClient.SqlClient, sql),
              controllerPi.home,
            ),
          );
          const links = Context.get(linked, PeerLinks);
          const pair = Effect.gen(function* () {
            const pairing = yield* receiver.auth.issuePairingCredential({
              scopes: mcpClientScopes("full-access"),
            });
            yield* links.link({
              url: receiver.url,
              pairingCode: pairing.credential,
              access: "full-access",
            });
          });
          yield* pair;
          const peerSession = (yield* receiver.auth.listSessions()).find(
            (session) => session.subject === "mcp-client",
          );
          assert.isDefined(peerSession);
          const receiverSql = Context.get(receiver.context, SqlClient.SqlClient);
          yield* receiverSql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectId}, 'Reviewed read-only fixture', ${receiverPi.cwd}, '[]', '2026-12-26', '2026-12-26')
      `;
          yield* putInboundPeerWorkerGrant(
            {
              peerSessionId: AuthSessionId.make(peerSession!.sessionId),
              delegatedAlias: bot.botId,
              projectId,
              expectedRevision: null,
              profile: {
                modelSelection: {
                  instanceId: receiverPi.instanceId,
                  model: receiverPi.model,
                  effort: "off",
                },
                workspaceStrategy: "project_root",
                access: "auto-accept-edits",
                allowedToolIds: [ToolId.make("read")],
              },
            },
            human,
          ).pipe(Effect.provide(receiver.context));
          yield* (yield* BotHostGrants).grant({
            botId: bot.botId,
            environmentId: receiver.descriptor.environmentId,
            projectId,
            capabilityCeiling: ["read", "dispatch"],
            expectedRevision: null,
          });
          const target = {
            environmentId: receiver.descriptor.environmentId,
            remoteProjectId: projectId,
          };
          const definition = compileWorkflowPlan(
            JSON.stringify({
              name: "reviewed-read",
              version: 1,
              botId: bot.botId,
              projectId: null,
              remoteReadTarget: target,
              nodes: [
                {
                  id: "read",
                  kind: "worker",
                  parameter: "Read review.txt and report availability.",
                  inputs: [],
                },
                {
                  id: "report",
                  kind: "output",
                  parameter: "",
                  inputs: [{ from: "read", when: "always" }],
                },
              ],
            }),
            "reviewed-read.1.flow.json",
          );
          const approval = { target, planDigest: canonicalJsonDigest(definition.plan) };
          const basePeer = Context.get(linked, PeerMcpClient);
          const calls: string[] = [];
          const peer: PeerMcpClient["Service"] = {
            call: (input) =>
              Effect.sync(() => calls.push(input.tool)).pipe(Effect.andThen(basePeer.call(input))),
          };
          const store = yield* WorkflowStore.make;
          const engine = WorkflowEngine.layer(
            [definition],
            Layer.succeed(WorkflowStore.WorkflowStore, store),
          ).pipe(
            Layer.provide(WorkflowAgentThreads.layer),
            Layer.provide(
              Layer.mergeAll(
                workflowSettings(),
                Layer.succeed(PeerLinks, links),
                Layer.succeed(PeerMcpClient, peer),
                Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const workflows = yield* Workflows;
            const start = {
              workflow: definition.name,
              version: definition.version,
              idempotencyKey: "read-one",
              responsibleBotId: bot.botId,
              projectId: null,
              remoteReadApproval: approval,
            };
            assert.equal(
              (yield* workflows
                .start(definition.name, {}, { version: 1, idempotencyKey: "not-reviewed" })
                .pipe(Effect.result))._tag,
              "Failure",
            );
            assert.equal(
              (yield* startHumanWorkflow(workflows, human, {
                ...start,
                remoteReadApproval: { ...approval, planDigest: "0".repeat(64) },
              }).pipe(Effect.result))._tag,
              "Failure",
            );
            assert.deepEqual(yield* sql`SELECT work_item_id FROM exodus_work_items`, []);
            assert.equal(receiverPi.endpoint.requestCount, 0);

            if (scheduled) {
              yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
              controllerPi.endpoint.enqueue({ chunks: [{ text: "Ready." }] });
              yield* (yield* MainService).send({
                botId: bot.botId,
                text: "Review a read-only schedule.",
              });
              // The finite budget must see the Main request's real completed usage.
              yield* waitUntil(
                Effect.gen(function* () {
                  const [done] = yield* sql<{ readonly status: string }>`
                  SELECT run.status FROM exodus_runs AS run
                  JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
                  WHERE binding.conversation_id = ${mainConversation.conversationId}
                  ORDER BY run.requested_at DESC LIMIT 1
                `;
                  if (done?.status === "completed") return done;
                  if (done && ["failed", "cancelled", "interrupted"].includes(done.status))
                    return yield* Effect.die(done);
                  return undefined;
                }),
              );
              const schedule = yield* approveReadSchedule(
                { botId: bot.botId, conversationId: mainConversation.conversationId },
                approval,
              );
              const [claim] = yield* dispatchReadOccurrence(schedule, workflows, "reviewed-clock");
              // The actual Pi usage receipt has no cost, despite completed tokens.
              // It is not a free call. The reviewed rule must stay unadmitted.
              assert.deepEqual(claim, {
                status: "pending",
                reason: "Recorded usage has an unknown cost, so the limit cannot be confirmed",
                runId: null,
              });
              assert.deepEqual(yield* sql`SELECT run_id FROM workflow_runs`, []);
              assert.deepEqual(yield* sql`SELECT work_item_id FROM exodus_work_items`, []);
              assert.deepEqual(yield* receiverSql`SELECT run_id FROM inbound_peer_worker_runs`, []);
              assert.isFalse(calls.includes("exodus_remote_worker_accept"));
              assert.equal(receiverPi.endpoint.requestCount, 0);
              return;
            }
            receiver.loseNextAcceptResponse();
            const { runId } = yield* startHumanWorkflow(workflows, human, start);
            const admitted = yield* waitUntil(
              Effect.gen(function* () {
                const [row] = yield* sql<{
                  readonly attemptId: string;
                  readonly childThreadId: string;
                  readonly phase: string;
                }>`
            SELECT attempt.attempt_id AS attemptId, attempt.child_thread_id AS childThreadId, attempt.phase
            FROM exodus_work_attempts attempt JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
            WHERE work.workflow_run_id = ${runId}
          `;
                const run = (yield* workflows.get(runId)).run;
                if (
                  run.status === "paused" ||
                  run.endedAt !== null ||
                  row?.phase === "result_committed"
                ) {
                  const facts = yield* sql`
                    SELECT attempt.phase, attempt.failure_reason, work.status
                    FROM exodus_work_attempts attempt JOIN exodus_work_items work ON work.work_item_id = attempt.work_item_id
                    WHERE work.workflow_run_id = ${runId}
                  `;
                  return yield* Effect.die({ detail: run.detail, facts, calls });
                }
                return row?.phase === "dispatch_unknown" ? row : undefined;
              }),
            );
            assert.deepEqual(yield* store.runningThreads(runId), [
              {
                threadId: admitted.childThreadId,
                remoteWorkAttemptId: admitted.attemptId,
              },
            ]);
            yield* waitUntil(
              Effect.gen(function* () {
                yield* reconcileRemoteWorkers().pipe(Effect.provideService(PeerMcpClient, peer));
                const run = (yield* workflows.get(runId)).run;
                return run.status === "completed" ? run : undefined;
              }),
            );
            const detail = yield* workflows.get(runId);
            assert.deepEqual(detail.run.result, { report: "The reviewed fixture is available." });
            const worker = detail.steps.find((step) => step.name === "read");
            assert.equal(worker?.formalRemoteAttemptId, admitted.attemptId);
            assert.equal(worker?.environmentId, target.environmentId);
            assert.isUndefined(worker?.modelEvidence);
            assert.equal(calls.filter((name) => name === "exodus_remote_worker_accept").length, 1);
            assert.ok(calls.includes("exodus_remote_worker_status"));
            assert.equal(
              (yield* receiverSql`
          SELECT run_id FROM inbound_peer_worker_runs
        `).length,
              1,
            );
            const [receiverSnapshot] = yield* receiverSql<{ readonly snapshot_json: string }>`
          SELECT snapshot_json FROM inbound_peer_worker_runs
        `;
            assert.deepEqual(JSON.parse(receiverSnapshot!.snapshot_json).allowedToolIds, ["read"]);
            assert.equal((yield* startHumanWorkflow(workflows, human, start)).runId, runId);
            assert.equal(controllerPi.endpoint.requestCount, 0);
            const [scopeRow] = yield* sql<{ readonly reviewed_remote_scope_json: string }>`
          SELECT reviewed_remote_scope_json FROM workflow_runs WHERE run_id = ${runId}
        `;
            const scope = JSON.parse(scopeRow!.reviewed_remote_scope_json) as {
              peerLinkDigest: string;
            };
            assert.match(scope.peerLinkDigest, /^[a-f0-9]{64}$/);
            yield* pair;
            const replay = yield* startHumanWorkflow(workflows, human, start).pipe(Effect.result);
            assert.equal(replay._tag, "Failure");
            const oldLink = yield* peer
              .call({
                environmentId: target.environmentId,
                expectedLinkDigest: scope.peerLinkDigest,
                tool: "exodus_remote_worker_status",
                arguments: { receiptKey: "remote-worker:" + admitted.attemptId },
                limits: { runtimeMode: "full-access", interactionMode: "default" },
                success: RemoteLeaseView,
              })
              .pipe(Effect.result);
            assert.equal(oldLink._tag, "Failure");
            if (oldLink._tag === "Failure") assert.equal(oldLink.failure.code, "capability_denied");
            assert.equal(
              (yield* receiverSql`SELECT run_id FROM inbound_peer_worker_runs`).length,
              1,
            );
          }).pipe(Effect.provide(engine));
        }).pipe(
          Effect.provide(hostGrantsLayer.pipe(Layer.provideMerge(productionPiLayer(controllerPi)))),
        );
      }),
    ).pipe(
      Effect.provide(HostResources.layer.pipe(Layer.provideMerge(piTestServices))),
      Effect.timeout("90 seconds"),
    ),
);
