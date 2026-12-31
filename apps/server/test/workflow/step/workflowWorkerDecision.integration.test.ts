// @effect-diagnostics-next-line nodeBuiltinImport:off -- Require the pinned Pi artifact at registration.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import {
  BindingId,
  type BotId,
  CommandId,
  ProjectId,
  RequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { MatterText } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { BotService } from "../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import * as EffectWorker from "../../../src/execution/effects/EffectWorker.ts";
import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import { ProjectionStoreV2 } from "../../../src/execution/projection/ProjectionStore.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../../src/host/connection/peer/PeerMcpClient.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import {
  readWorkAttemptByChildThreadInTx,
  readWorkItemInTx,
} from "../../../src/work/item/workStore.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import {
  step,
  stop,
  workflow,
  type WorkflowDefinition,
} from "../../../src/workflow/definition/workflow.ts";
import * as WorkflowForge from "../../../src/workflow/observation/WorkflowForge.ts";
import { HumanWorkflowStart } from "../../../src/workflow/run/humanWorkflowStart.ts";
import * as WorkflowEngine from "../../../src/workflow/run/WorkflowEngine.ts";
import { Workflows } from "../../../src/workflow/run/Workflows.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { agent } from "../../../src/workflow/step/workflowAgent.ts";
import { layerTest as workflowSettings } from "../../../src/host/settings/serverSettings.ts";
import * as WorkflowAgentThreads from "../../../src/workflow/step/WorkflowAgentThreads.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import { productionPiLayer } from "../../testkit/execution/executionRuntime.testkit.ts";
import {
  declaredMainTools,
  mainToolReply,
  mainToolResult,
} from "../../testkit/model/installedMainTools.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../../testkit/pi/piTestHarness.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

type Pi = Effect.Success<ReturnType<typeof makePiTestHarness>>;

const baselineModel = "local-contract/baseline";
const artifactRelativePath = "proof/conjecture-a.md";
const artifactSentinel =
  "CONJECTURE_A_BOUNDARY_SPEC_V1: verify bounded n <= 8 without editing main";
const privateDecisionSentinel = "PRIVATE_MATTER_DECISION_NOT_FOR_WORKER";
const privateProgressSentinel = "PRIVATE_MATTER_PROGRESS_NOT_FOR_WORKER";
const privateQuestionSentinel = "PRIVATE_MATTER_QUESTION_NOT_FOR_WORKER";
const sharedDecisionSentinel = "SHARED_FROZEN_DECISION_ONLY_FOR_MAIN";

const workerDeniedTools = [
  "mcp__exodus__exodus_matters",
  "mcp__exodus__exodus_history_search",
  "mcp__exodus__exodus_history_read",
  "mcp__exodus__exodus_history_context",
  "mcp__exodus__exodus_start_worker",
] as const;

const DecisionPayloadSchema = Schema.Struct({
  hypothesis: Schema.String,
  artifactPath: Schema.String,
  approvedDecision: Schema.Literals(["gather_evidence", "stop_for_user"]),
  decisionSummary: Schema.String,
});

const Step1OutcomeSchema = Schema.Struct({
  counterexampleFound: Schema.Boolean,
  findingSummary: Schema.String,
  artifactPath: Schema.String,
  step1ThreadId: Schema.String,
});

const DecisionRunResultSchema = Schema.Struct({
  action: Schema.Literals(["evidence_gathered"]),
  step1ThreadId: Schema.String,
  step2ThreadId: Schema.String,
  artifactPath: Schema.String,
  step1Finding: Schema.String,
  step2Summary: Schema.String,
});

const EmptyPayloadSchema = Schema.Struct({});

const StructuredDecisionOutputSchema = Schema.Struct({
  counterexampleFound: Schema.Boolean,
  nextAction: Schema.Literals(["gather_evidence", "stop_for_user"]),
});

const workReportReply = (summary: string, status: "completed" | "partial" = "completed") => ({
  chunks: [
    {
      text: [
        summary,
        "```work-result",
        JSON.stringify({ status, artifacts: [], unfinishedItems: [] }),
        "```",
      ].join("\n"),
    },
  ],
});

const withWorkflowPi = <A, E, R>(
  run: (pi: Pi) => Effect.Effect<A, E, R>,
  withThreadToolkit = false,
) =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness();
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    return yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      return yield* run(pi);
    }).pipe(Effect.provide(productionPiLayer(pi, { withThreadToolkit })));
  }).pipe(Effect.provide(piTestServices));

const setupWorkflowEnvironment = Effect.fn("WorkflowWorkerDecisionTest.setup")(function* (pi: Pi) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService;
  const bots = yield* BotService;
  const dispatch = yield* makeCommandDispatch(operatorPrincipal);
  const orchestrator = yield* InternalCommandWrites;
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const projectId = ProjectId.make("project:proof-decision-baseline");
  const mainThreadId = ThreadId.make("thread:mira-main-baseline");
  const mainBindingId = BindingId.make("binding:mira-main-baseline");

  yield* fs.makeDirectory(path.join(pi.cwd, "proof"), { recursive: true });
  yield* fs.writeFileString(
    path.join(pi.cwd, artifactRelativePath),
    `${artifactSentinel}\nDo not modify the main manuscript.\n`,
  );
  yield* projects.create({
    commandId: CommandId.make("create-proof-baseline-project"),
    projectId,
    title: "Proof baseline project",
    workspaceRoot: pi.cwd,
  });
  const { bot, mainConversation } = yield* bots.createBot({
    name: "Mira",
    identityColor: "sage",
    defaultModel: { instanceId: pi.instanceId, model: baselineModel, effort: "off" },
  });
  const grantReceipt = yield* dispatch({
    requestId: RequestId.make("grant-mira-proof-project"),
    command: GrantBotProjectCommand,
    expectedVersion: null,
    payload: {
      botId: bot.botId,
      projectId,
      reason: "Workflow worker decision baseline fixture",
    },
  });
  expect(grantReceipt.outcome.kind).toBe("success");

  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
      thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${mainBindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 1,
      ${projectId}, ${pi.cwd}, ${mainThreadId}, 'valid', 1, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_current_bindings (
      binding_id, conversation_id, bot_id, binding_kind, version, updated_at
    ) VALUES (
      ${mainBindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 1, ${now}
    )
  `;
  yield* orchestrator({
    type: "thread.create",
    commandId: CommandId.make("create-mira-main-thread"),
    threadId: mainThreadId,
    projectId,
    title: "Mira Main",
    modelSelection: {
      instanceId: pi.instanceId,
      model: baselineModel,
      options: [{ id: "thinking", value: "off" }],
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });

  const privateMatterText: MatterText = {
    title: "Conjecture A proof tracking",
    goal: "Check minimal counterexample before expanding evidence",
    decisions: privateDecisionSentinel,
    progress: privateProgressSentinel,
    next: "Gather bounded witness evidence if no minimal counterexample is found",
    questions: [privateQuestionSentinel],
  };
  const organized = yield* changeMatter(operatorPrincipal, {
    action: "organize",
    requestId: RequestId.make("organize-proof-matter"),
    draft: { text: privateMatterText, sources: [], documentIds: [] },
  });
  yield* changeMatter(operatorPrincipal, {
    action: "share",
    requestId: RequestId.make("share-proof-matter-with-mira"),
    matterId: organized.matterId,
    expectedVersion: organized.version,
    botId: bot.botId,
    text: {
      ...privateMatterText,
      decisions: sharedDecisionSentinel,
      progress: "Shared snapshot for Main only",
      questions: [],
    },
  });

  return {
    botId: bot.botId,
    projectId,
    mainThreadId,
    matterId: organized.matterId,
  };
});

const makeWorkflowEngineLayer = Effect.fn("WorkflowWorkerDecisionTest.makeEngine")(function* (
  definitions: ReadonlyArray<WorkflowDefinition>,
) {
  const store = yield* WorkflowStore.make;
  return WorkflowEngine.layer(definitions, Layer.succeed(WorkflowStore.WorkflowStore, store)).pipe(
    Layer.provide(WorkflowAgentThreads.layer),
    Layer.provide(
      Layer.mergeAll(
        workflowSettings(),
        Layer.mock(PeerLinks)({}),
        Layer.mock(PeerMcpClient)({}),
        Layer.succeed(WorkflowForge.WorkflowForge, WorkflowForge.unavailable),
      ),
    ),
  );
});

const makeTwoStepDecisionWorkflow = (botId: BotId, projectId: ProjectId) =>
  workflow(
    "counterexample-two-step-decision",
    {
      version: 1,
      payload: DecisionPayloadSchema,
      returns: DecisionRunResultSchema,
      agent: { botId, projectId, target: { kind: "worker" } },
    },
    (payload) =>
      Effect.gen(function* () {
        const search = yield* agent("search-counterexample", {
          brief: [
            `Inspect ${payload.artifactPath} and search for a minimal counterexample for: ${payload.hypothesis}.`,
            "Do not edit the main manuscript. Report whether a minimal counterexample was found.",
          ].join("\n"),
        });
        const recorded = yield* step(
          "classify-step1-outcome",
          { returns: Step1OutcomeSchema },
          Effect.sync(() => ({
            counterexampleFound: search.value.startsWith("MINIMAL_COUNTEREXAMPLE_FOUND:"),
            findingSummary: (search.value.split("\n")[0] ?? search.value).trim(),
            artifactPath: payload.artifactPath,
            step1ThreadId: search.thread.threadId,
          })),
        );
        if (
          recorded.counterexampleFound ||
          !recorded.findingSummary.startsWith("MINIMAL_COUNTEREXAMPLE_NOT_FOUND:")
        ) {
          return yield* stop("Review the first finding before any further work.");
        }
        if (payload.approvedDecision === "stop_for_user") {
          return yield* stop(
            `No minimal counterexample found; stopped per approved decision (${payload.decisionSummary}) after ${recorded.artifactPath}.`,
          );
        }
        const evidence = yield* agent("gather-evidence", {
          brief: [
            "Step 1 did not find a minimal counterexample. Continue according to the approved decision.",
            `Approved decision (${payload.approvedDecision}): ${payload.decisionSummary}`,
            `Step 1 artifact path: ${recorded.artifactPath}`,
            `Step 1 thread: ${recorded.step1ThreadId}`,
            `Step 1 finding: ${recorded.findingSummary}`,
            "Gather bounded witness evidence without touching the main manuscript.",
          ].join("\n"),
        });
        return {
          action: "evidence_gathered" as const,
          step1ThreadId: recorded.step1ThreadId,
          step2ThreadId: evidence.thread.threadId,
          artifactPath: recorded.artifactPath,
          step1Finding: recorded.findingSummary,
          step2Summary: (evidence.value.split("\n")[0] ?? evidence.value).trim(),
        };
      }),
  );

const waitForAttemptCommitted = Effect.fn("WorkflowWorkerDecisionTest.waitForAttemptCommitted")(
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
  Effect.timeout("20 seconds"),
);

const assertNoPrivateLeaksOrMainTools = (pi: Pi) => {
  for (const request of pi.endpoint.requests) {
    expect(request.rawBody).not.toContain(privateDecisionSentinel);
    expect(request.rawBody).not.toContain(privateProgressSentinel);
    expect(request.rawBody).not.toContain(privateQuestionSentinel);
    expect(request.rawBody).not.toContain(sharedDecisionSentinel);
    const tools = declaredMainTools(request.body);
    for (const deniedTool of workerDeniedTools) {
      expect(tools).not.toContain(deniedTool);
    }
  }
};

const assertMainUntouched = Effect.fn("WorkflowWorkerDecisionTest.assertMainUntouched")(function* (
  mainThreadId: ThreadId,
) {
  const projections = yield* ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const projection = yield* projections.getThreadProjection(mainThreadId);
  expect(projection.runs).toEqual([]);
  expect(projection.messages).toEqual([]);
  expect(yield* sql`SELECT run_id FROM exodus_runs WHERE thread_id = ${mainThreadId}`).toEqual([]);
  expect(yield* sql`SELECT delivery_id FROM exodus_observation_deliveries`).toEqual([]);
});

it.live(
  "runs two formal Worker steps without external events, passes the approved decision and step-1 artifact to gather evidence on a distinct attempt, and never impersonates Main",
  () =>
    withWorkflowPi((pi) =>
      Effect.gen(function* () {
        const target = yield* setupWorkflowEnvironment(pi);
        const definition = makeTwoStepDecisionWorkflow(target.botId, target.projectId);
        const engine = yield* makeWorkflowEngineLayer([definition]);
        const sql = yield* SqlClient.SqlClient;

        const approvedDecisionSummary =
          "APPROVED_DECISION: when no minimal counterexample is found, gather bounded witness evidence without modifying the main manuscript";
        const step1Finding =
          "MINIMAL_COUNTEREXAMPLE_NOT_FOUND: exhausted n <= 8 against proof/conjecture-a.md; boundary remains open at n = 9.";
        const step2Finding =
          "EVIDENCE_GATHERED: verified bounded witness table for n = 9 from proof/conjecture-a.md without touching the main manuscript.";

        pi.endpoint.enqueue(
          mainToolReply("read-conjecture", "read", { path: artifactRelativePath }),
          workReportReply(step1Finding),
          workReportReply(step2Finding),
        );

        yield* Effect.gen(function* () {
          const workflows = yield* Workflows;
          const { runId } = yield* workflows
            .start(
              definition.name,
              {
                hypothesis: "Conjecture A holds for every bounded graph with invariant K <= 8",
                artifactPath: artifactRelativePath,
                approvedDecision: "gather_evidence",
                decisionSummary: approvedDecisionSummary,
              },
              { idempotencyKey: "two-step-gather-evidence" },
            )
            .pipe(
              Effect.provideService(HumanWorkflowStart, {
                principal: operatorPrincipal,
                responsibleBotId: target.botId,
                projectId: target.projectId,
              }),
            );

          const finished = yield* workflows
            .waitFor(
              runId,
              (run) =>
                run.status === "completed" || run.status === "stopped" || run.status === "paused",
            )
            .pipe(Effect.timeout("30 seconds"));

          expect({ status: finished.status, detail: finished.detail }).toEqual({
            status: "completed",
            detail: null,
          });
          const runDetail = yield* workflows.get(runId);
          expect(runDetail.steps.map((entry) => entry.name)).toEqual([
            "search-counterexample",
            "classify-step1-outcome",
            "gather-evidence",
          ]);
          const step1Record = runDetail.steps.find(
            (entry) => entry.name === "search-counterexample",
          )!;
          const step2Record = runDetail.steps.find((entry) => entry.name === "gather-evidence")!;
          expect(step1Record.threadId).toEqual(expect.any(String));
          expect(step2Record.threadId).toEqual(expect.any(String));
          expect(step2Record.threadId).not.toBe(step1Record.threadId);
          expect(finished.result).toEqual({
            action: "evidence_gathered",
            step1ThreadId: step1Record.threadId,
            step2ThreadId: step2Record.threadId,
            artifactPath: artifactRelativePath,
            step1Finding,
            step2Summary: step2Finding,
          });

          const step1Attempt = yield* waitForAttemptCommitted(ThreadId.make(step1Record.threadId!));
          const step2Attempt = yield* waitForAttemptCommitted(ThreadId.make(step2Record.threadId!));
          expect(step1Attempt.attemptId).not.toBe(step2Attempt.attemptId);
          expect(step1Attempt.workItemId).not.toBe(step2Attempt.workItemId);
          expect(step1Attempt.bindingId).not.toBe(step2Attempt.bindingId);
          expect(step1Attempt.childThreadId).not.toBe(step2Attempt.childThreadId);
          expect(step1Attempt.runId).not.toBeNull();
          expect(step2Attempt.runId).not.toBeNull();
          expect(step1Attempt.runId).not.toBe(step2Attempt.runId);
          for (const attempt of [step1Attempt, step2Attempt]) {
            expect(attempt).toMatchObject({
              launchMode: "idle_standalone",
              parentRunId: null,
              completionWake: "never",
              phase: "result_committed",
              terminalOutcome: "completed",
              result: { sourceId: expect.any(String), revision: 1 },
            });
            const source = yield* lookupFormalSource(attempt.result!.sourceId);
            expect(source).toMatchObject({
              publicationStatus: "committed",
              revision: 1,
              owner: { kind: "restricted_work", workItemId: attempt.workItemId },
              author: {
                kind: "worker",
                attemptId: attempt.attemptId,
                responsibleBotId: target.botId,
                dispatchedByBotId: null,
              },
              locator: { kind: "thread_message", threadId: attempt.childThreadId },
            });
          }

          const step1Item = yield* readWorkItemInTx(step1Attempt.workItemId);
          const step2Item = yield* readWorkItemInTx(step2Attempt.workItemId);
          expect(step1Item).toMatchObject({
            responsibleBotId: target.botId,
            projectId: target.projectId,
            origin: {
              bindingId: null,
              conversationId: null,
              messageId: null,
              initiator: { kind: "workflow_step", runId, stepName: "search-counterexample" },
              audience: { kind: "bot_private", botId: target.botId },
            },
          });
          expect(step2Item).toMatchObject({
            responsibleBotId: target.botId,
            projectId: target.projectId,
            origin: {
              bindingId: null,
              conversationId: null,
              messageId: null,
              initiator: { kind: "workflow_step", runId, stepName: "gather-evidence" },
              audience: { kind: "bot_private", botId: target.botId },
            },
          });

          const bindings = yield* sql<{
            bindingId: string;
            kind: string;
            conversationId: string | null;
          }>`
            SELECT binding_id AS bindingId, kind, conversation_id AS conversationId
            FROM exodus_execution_bindings
            WHERE binding_id IN (${step1Attempt.bindingId}, ${step2Attempt.bindingId})
          `;
          expect(bindings).toHaveLength(2);
          for (const binding of bindings) {
            expect(binding.kind).toBe("ephemeral_worker");
            expect(binding.conversationId).toBeNull();
          }

          expect(pi.endpoint.requestCount).toBe(3);
          expect(pi.launches.length).toBeGreaterThanOrEqual(2);
          expect(declaredMainTools(pi.endpoint.requests[0]!.body)).toEqual(
            expect.arrayContaining(["read", "tool_search"]),
          );
          expect(mainToolResult(pi.endpoint.requests[1]!.body, "read-conjecture")).toContain(
            artifactSentinel,
          );
          const step2Request = pi.endpoint.requests[2]!;
          expect(step2Request.rawBody).toContain(approvedDecisionSummary);
          expect(step2Request.rawBody).toContain(step1Finding);
          expect(step2Request.rawBody).toContain(artifactRelativePath);
          expect(step2Request.rawBody).toContain(step1Record.threadId!);
          assertNoPrivateLeaksOrMainTools(pi);
          yield* assertMainUntouched(target.mainThreadId);
        }).pipe(Effect.provide(engine));
      }),
    ),
);

it.live.each(["completed", "partial"] as const)(
  "stops automatic continuation after a %s search that requires user input",
  (status) =>
    withWorkflowPi((pi) =>
      Effect.gen(function* () {
        const target = yield* setupWorkflowEnvironment(pi);
        const definition = makeTwoStepDecisionWorkflow(target.botId, target.projectId);
        const engine = yield* makeWorkflowEngineLayer([definition]);
        const sql = yield* SqlClient.SqlClient;

        const stopDecisionSummary =
          "APPROVED_DECISION: stop and ask the user if no minimal counterexample is found";
        const step1Finding =
          "MINIMAL_COUNTEREXAMPLE_NOT_FOUND: exhausted n <= 8 against proof/conjecture-a.md; waiting for user direction.";

        pi.endpoint.enqueue(
          mainToolReply("read-conjecture-stop", "read", { path: artifactRelativePath }),
          workReportReply(step1Finding, status),
        );

        yield* Effect.gen(function* () {
          const workflows = yield* Workflows;
          const { runId } = yield* workflows
            .start(
              definition.name,
              {
                hypothesis: "Conjecture A holds for every bounded graph with invariant K <= 8",
                artifactPath: artifactRelativePath,
                approvedDecision: "stop_for_user",
                decisionSummary: stopDecisionSummary,
              },
              { idempotencyKey: "two-step-stop-for-user" },
            )
            .pipe(
              Effect.provideService(HumanWorkflowStart, {
                principal: operatorPrincipal,
                responsibleBotId: target.botId,
                projectId: target.projectId,
              }),
            );

          const finished = yield* workflows
            .waitFor(
              runId,
              (run) =>
                run.status === "completed" || run.status === "stopped" || run.status === "paused",
            )
            .pipe(Effect.timeout("30 seconds"));

          if (status === "partial") {
            expect(finished.status).toBe("paused");
            expect(finished.detail).toContain("partial");
            expect(finished.resumesAt).toBeNull();
            expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toHaveLength(1);
            expect(pi.endpoint.requestCount).toBe(2);
            pi.endpoint.enqueue(workReportReply(step1Finding));
            yield* workflows.resume(runId);
            const resumed = yield* workflows
              .waitFor(
                runId,
                (run) =>
                  run.status === "stopped" ||
                  (run.status === "paused" && run.detail !== finished.detail),
              )
              .pipe(Effect.timeout("15 seconds"));
            expect(resumed.status).toBe("stopped");
            expect(pi.endpoint.requestCount).toBe(3);
            expect(yield* sql`SELECT causal_depth AS depth FROM exodus_work_items`).toEqual([
              { depth: 1 },
            ]);
            expect(
              yield* sql`
              SELECT attempt_ordinal AS ordinal, completion_wake AS wake FROM exodus_work_attempts ORDER BY ordinal
            `,
            ).toEqual([
              { ordinal: 1, wake: "never" },
              { ordinal: 2, wake: "never" },
            ]);
            yield* assertMainUntouched(target.mainThreadId);
            return;
          }
          expect(finished.status).toBe("stopped");
          expect(finished.detail).toContain("No minimal counterexample found");
          expect(finished.detail).toContain(stopDecisionSummary);
          expect(finished.detail).toContain(artifactRelativePath);

          const runDetail = yield* workflows.get(runId);
          expect(runDetail.steps.map((entry) => entry.name)).toEqual([
            "search-counterexample",
            "classify-step1-outcome",
          ]);
          const step1Record = runDetail.steps.find(
            (entry) => entry.name === "search-counterexample",
          )!;
          expect(step1Record.threadId).toEqual(expect.any(String));

          const step1Attempt = yield* waitForAttemptCommitted(ThreadId.make(step1Record.threadId!));
          expect(step1Attempt).toMatchObject({
            launchMode: "idle_standalone",
            parentRunId: null,
            completionWake: "never",
            phase: "result_committed",
            terminalOutcome: "completed",
          });

          const workItems = yield* sql<{ workItemId: string; stepName: string | null }>`
            SELECT work_item_id AS workItemId, workflow_step_name AS stepName
            FROM exodus_work_items
          `;
          expect(workItems).toEqual([
            { workItemId: step1Attempt.workItemId, stepName: "search-counterexample" },
          ]);
          expect(yield* sql`SELECT attempt_id FROM exodus_work_attempts`).toHaveLength(1);
          expect(pi.endpoint.requestCount).toBe(2);
          expect(mainToolResult(pi.endpoint.requests[1]!.body, "read-conjecture-stop")).toContain(
            artifactSentinel,
          );
          assertNoPrivateLeaksOrMainTools(pi);
          yield* assertMainUntouched(target.mainThreadId);
        }).pipe(Effect.provide(engine));
      }),
    ),
);

it.live(
  "uses only accepted same-Run structured results from formal local Workers, still rejects Main targets and keeps Worker capabilities narrow",
  () =>
    withWorkflowPi(
      (pi) =>
        Effect.gen(function* () {
          const target = yield* setupWorkflowEnvironment(pi);
          const sql = yield* SqlClient.SqlClient;

          const mainTargetedWorkflow = workflow(
            "main-targeted-decision",
            {
              version: 1,
              payload: EmptyPayloadSchema,
              agent: {
                botId: target.botId,
                projectId: target.projectId,
                target: { kind: "main", threadId: target.mainThreadId },
              },
            },
            () => step("noop", { returns: Schema.Void }, Effect.void),
          );

          const structuredReturnsWorkflow = workflow(
            "structured-worker-decision",
            {
              version: 1,
              payload: EmptyPayloadSchema,
              returns: Schema.String,
              agent: {
                botId: target.botId,
                projectId: target.projectId,
                target: { kind: "worker" },
              },
            },
            () =>
              Effect.map(
                agent.try("structured-step", {
                  brief: "Return a structured decision.",
                  returns: StructuredDecisionOutputSchema,
                }),
                (result) =>
                  result.outcome === "failed" ? result.reason : JSON.stringify(result.value),
              ),
          );

          const probeWorkerToolsWorkflow = workflow(
            "probe-worker-matter-history-gap",
            {
              version: 1,
              payload: EmptyPayloadSchema,
              returns: Schema.String,
              agent: {
                botId: target.botId,
                projectId: target.projectId,
                target: { kind: "worker" },
              },
            },
            () =>
              Effect.map(
                agent("probe-tools", {
                  brief:
                    "Check whether you can discover Matter or conversation history tools under your responsible Bot.",
                }),
                (result) => result.thread.threadId,
              ),
          );

          const engine = yield* makeWorkflowEngineLayer([
            mainTargetedWorkflow,
            structuredReturnsWorkflow,
            probeWorkerToolsWorkflow,
          ]);

          yield* Effect.gen(function* () {
            const workflows = yield* Workflows;
            const humanContext = {
              principal: operatorPrincipal,
              responsibleBotId: target.botId,
              projectId: target.projectId,
            } as const;

            const mainRejected = yield* workflows
              .start(mainTargetedWorkflow.name, {}, { idempotencyKey: "gap-main-target" })
              .pipe(Effect.provideService(HumanWorkflowStart, humanContext), Effect.flip);
            expect(mainRejected._tag).toBe("WorkflowInputError");
            expect(mainRejected.message).toContain("Select an authorized Worker target");

            expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toEqual([]);
            expect(pi.endpoint.requestCount).toBe(0);
            const acceptedDecision = { counterexampleFound: false, nextAction: "gather_evidence" };
            const contradictoryText = '{"counterexampleFound":true,"nextAction":"stop_for_user"}';
            pi.endpoint.enqueue(
              mainToolReply("discover-submit", "tool_search", { query: "exodus_submit_output" }),
              mainToolReply("submit-accepted", "mcp__exodus__exodus_submit_output", {
                json: JSON.stringify(acceptedDecision),
              }),
              workReportReply(contradictoryText),
            );
            const { runId: structuredRunId } = yield* workflows
              .start(structuredReturnsWorkflow.name, {}, { idempotencyKey: "structured-returns" })
              .pipe(Effect.provideService(HumanWorkflowStart, humanContext));
            const structuredEnd = yield* workflows
              .waitFor(
                structuredRunId,
                (run) => run.status === "completed" || run.status === "paused",
              )
              .pipe(Effect.timeout("20 seconds"));
            expect(structuredEnd.status).toBe("completed");
            const record = yield* workflows.get(structuredRunId);
            const acceptedAttempt = yield* waitForAttemptCommitted(
              ThreadId.make(record.steps[0]!.threadId!),
            );
            expect(acceptedAttempt.terminalOutcome).toBe("completed");
            expect(acceptedAttempt.runId).not.toBeNull();
            const projections = yield* ProjectionStoreV2;
            const acceptedRun = yield* projections.getRun(
              acceptedAttempt.childThreadId,
              acceptedAttempt.runId!,
            );
            expect(
              structuredEnd.result,
              JSON.stringify({
                nativeStatus: acceptedRun?.status,
                nativeSchema: acceptedRun?.outputSchema,
                nativeOutput: acceptedRun?.output,
                firstRequestTools: declaredMainTools(pi.endpoint.requests[0]!.body),
                discoveredTools: declaredMainTools(pi.endpoint.requests[1]!.body),
                toolResult: mainToolResult(pi.endpoint.requests[2]!.body, "submit-accepted"),
                attempt: { runId: acceptedAttempt.runId, phase: acceptedAttempt.phase },
              }),
            ).toBe(JSON.stringify(acceptedDecision));
            expect(acceptedRun?.output?.value).toEqual(acceptedDecision);
            expect(mainToolResult(pi.endpoint.requests[2]!.body, "submit-accepted")).toContain(
              acceptedAttempt.runId!,
            );
            const [frozen] = yield* sql<{ schema: string }>`
            SELECT json_extract(snapshot_json, '$.workerOutputSchema') AS schema
            FROM exodus_execution_snapshots WHERE snapshot_id = ${acceptedAttempt.executionSnapshotId}
          `;
            expect(JSON.parse(frozen!.schema)).toEqual(acceptedRun?.outputSchema);

            // A rejected submission followed by JSON-looking prose still is not an accepted output.
            pi.endpoint.enqueue(
              mainToolReply("discover-invalid", "tool_search", { query: "exodus_submit_output" }),
              mainToolReply("submit-invalid", "mcp__exodus__exodus_submit_output", {
                json: '{"counterexampleFound":"not a boolean","nextAction":"gather_evidence"}',
              }),
              workReportReply(JSON.stringify(acceptedDecision)),
            );
            const { runId: missingRunId } = yield* workflows
              .start(
                structuredReturnsWorkflow.name,
                {},
                { idempotencyKey: "missing-accepted-output" },
              )
              .pipe(Effect.provideService(HumanWorkflowStart, humanContext));
            const missingEnd = yield* workflows
              .waitFor(missingRunId, (run) => run.status === "completed" || run.status === "paused")
              .pipe(Effect.timeout("20 seconds"));
            expect(missingEnd.status).toBe("completed");
            expect(missingEnd.result).toContain("without an available accepted structured result");
            expect(pi.endpoint.requestCount).toBe(6);
            const records = yield* sql<{ runId: string; attempts: number }>`
            SELECT work.workflow_run_id AS runId, COUNT(attempt.attempt_id) AS attempts
            FROM exodus_work_items work JOIN exodus_work_attempts attempt ON attempt.work_item_id = work.work_item_id
            GROUP BY work.workflow_run_id ORDER BY work.workflow_run_id
          `;
            expect(records).toHaveLength(2);
            expect(records.map(({ attempts }) => Number(attempts))).toEqual([1, 1]);

            pi.endpoint.enqueue(
              mainToolReply("search-matters", "tool_search", { query: "exodus_matters" }),
              mainToolReply("search-history", "tool_search", { query: "exodus_history_search" }),
              workReportReply(
                "CAPABILITY_GAP_CONFIRMED: neither Matter nor Bot history tools are discoverable by an ephemeral workflow Worker.",
              ),
            );
            const { runId: probeRunId } = yield* workflows
              .start(probeWorkerToolsWorkflow.name, {}, { idempotencyKey: "gap-worker-tools" })
              .pipe(Effect.provideService(HumanWorkflowStart, humanContext));
            const probeEnd = yield* workflows
              .waitFor(probeRunId, (run) => run.status === "completed" || run.status === "paused")
              .pipe(Effect.timeout("30 seconds"));
            expect(probeEnd.status).toBe("completed");
            const probeThreadId = ThreadId.make(String(probeEnd.result));
            const probeAttempt = yield* waitForAttemptCommitted(probeThreadId);
            expect(probeAttempt.terminalOutcome).toBe("completed");

            expect(pi.endpoint.requestCount).toBe(9);
            expect(declaredMainTools(pi.endpoint.requests[6]!.body)).toContain("tool_search");
            expect(mainToolResult(pi.endpoint.requests[7]!.body, "search-matters")).not.toContain(
              "exodus_matters",
            );
            expect(mainToolResult(pi.endpoint.requests[8]!.body, "search-history")).not.toContain(
              "exodus_history_search",
            );
            assertNoPrivateLeaksOrMainTools(pi);

            // Native workflow-started formal Workers do not populate exodus_matter_work_requests yet.
            expect(
              yield* queryMatters(operatorPrincipal, {
                action: "workResults",
                matterId: target.matterId,
              }),
            ).toEqual({ kind: "workResults", items: [] });

            yield* assertMainUntouched(target.mainThreadId);
          }).pipe(Effect.provide(engine));
        }),
      true,
    ),
);
