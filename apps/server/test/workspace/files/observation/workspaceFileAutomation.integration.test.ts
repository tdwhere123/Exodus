import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createHash } from "node:crypto";

import { expect, it } from "@effect/vitest";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import {
  BindingId,
  CommandId,
  ObservationRuleId,
  ObservationSubscriptionId,
  ProjectId,
  RequestId,
  Revision,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { drainAutomationFeed } from "../../../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../../../src/automation/delivery/observationExecution.ts";
import { BotService } from "../../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../../src/composition/runtime/CommandDispatch.ts";
import * as EffectWorker from "../../../../src/execution/engine/effects/EffectWorker.ts";
import { OrchestratorV2 } from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
} from "../../../../src/observation/truth/observationStore.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import { WorkService } from "../../../../src/work/item/workService.ts";
import { ProjectService } from "../../../../src/workspace/project/store/ProjectService.ts";
import { noteSelfWrite } from "../../../../src/workspace/files/leases/selfWriteLog.ts";
import {
  workspaceFileFilterDigest,
  workspaceFileTargetKey,
} from "../../../../src/workspace/files/observation/workspaceFileSource.ts";
import {
  startWorkspaceFileWatch,
  stopWorkspaceFileWatch,
} from "../../../../src/workspace/files/observation/workspaceFileWatch.ts";
import { operatorPrincipal } from "../../../access/session/Authorization.testkit.ts";
import { grantObservationWorker } from "../../../automation/delivery/observationWorker.testkit.ts";
import { productionPiLayer } from "../../../testkit/execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices } from "../../../testkit/pi/piTestHarness.ts";

const model = "local-contract/baseline";

const waitFor = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
  Effect.gen(function* () {
    let last: A | undefined;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      last = yield* read;
      if (ready(last)) return last;
      yield* Effect.sleep("100 millis");
    }
    return yield* Effect.die(
      `Timed out waiting for workspace file automation: ${JSON.stringify(last)}`,
    );
  });

it.live("starts an independent worker for an external file change and does not wake Main", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({
      replies: [{ chunks: [{ text: "Observed the file." }] }],
    });
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    const root = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-files-auto-")).then((dir) =>
        NodeFSP.realpath(dir),
      ),
    );
    const subscriptionId = ObservationSubscriptionId.make("workspace-files-auto");
    yield* Effect.addFinalizer(() =>
      stopWorkspaceFileWatch(subscriptionId).pipe(
        Effect.orDie,
        Effect.andThen(Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }))),
      ),
    );
    yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const work = yield* WorkService;
      const execution = makeObservationExecution({ work });
      const bots = yield* BotService;
      const projects = yield* ProjectService;
      const orchestrator = yield* OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:workspace-files");
      const threadId = ThreadId.make("thread:workspace-files");
      const bindingId = BindingId.make("binding:workspace-files");
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* projects.create({
        commandId: CommandId.make("create-workspace-files-project"),
        projectId,
        title: "Workspace files",
        workspaceRoot: root,
      });
      const { bot, mainConversation } = yield* bots.createBot({
        name: "File observer",
        identityColor: "green",
        defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
      });
      const granted = yield* Effect.flatMap(makeCommandDispatch(operatorPrincipal), (dispatch) =>
        dispatch({
          requestId: RequestId.make(GrantBotProjectCommand),
          command: GrantBotProjectCommand,
          expectedVersion: null,
          payload: { botId: bot.botId, projectId, reason: "Workspace file observation" },
        }),
      );
      expect(granted.outcome.kind).toBe("success");
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
          thread_id, status, version, created_at, updated_at
        ) VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main',
          1, ${projectId}, ${root}, ${threadId}, 'valid', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_current_bindings (
          binding_id, conversation_id, bot_id, binding_kind, version, updated_at
        ) VALUES (${bindingId}, ${mainConversation.conversationId}, ${bot.botId}, 'bot_main', 1, ${now})
      `;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-workspace-files-thread"),
        threadId,
        projectId,
        title: "Workspace files Main",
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
      const config = {
        projectId,
        directory: root,
        debounceMs: 80,
        respectGitignore: false,
      };
      const subscription = yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles,
        targetKey: workspaceFileTargetKey(config),
        credentialScopeKey: projectId,
        filterDigest: workspaceFileFilterDigest(config),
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
      const { grantId, audience } = yield* grantObservationWorker({
        id: "grant:workspace-files",
        botId: bot.botId,
        projectId,
        triggers: [BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles],
        allowOfflineCatchup: false,
      });
      yield* createRuleInTx({
        ruleId: ObservationRuleId.make("workspace-files-rule"),
        subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: bot.botId,
        targetProjectId: projectId,
        workflowName: null,
        creatorKind: "user",
        grantId,
        grantRevision: Revision.make(1),
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect workspace files",
          params: {},
          toolIds: [],
          audience,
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
      yield* startWorkspaceFileWatch(subscription);
      pi.endpoint.enqueue({ chunks: [{ text: "Observed the file." }] });
      yield* Effect.sync(() => {
        NodeFS.writeFileSync(NodePath.join(root, "external.txt"), "outside");
      });
      const deliveries = () =>
        sql<{ status: string; channel: string }>`
          SELECT status, channel FROM exodus_observation_deliveries
          WHERE subscription_id = ${subscriptionId}
          ORDER BY rowid
        `;
      yield* waitFor(deliveries(), (rows) =>
        rows.some((row) => row.channel === "worker_execution"),
      );
      yield* drainAutomationFeed();
      yield* execution.drain();
      const woken = yield* waitFor(deliveries(), (rows) =>
        rows.some((row) => row.channel === "worker_execution" && row.status === "admitted"),
      );
      expect(
        woken.filter((row) => row.channel === "worker_execution").map((row) => row.status),
      ).toEqual(["admitted"]);
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toEqual([]);
      yield* waitFor(
        Effect.sync(() => pi.endpoint.requestCount),
        (count) => count >= 1,
      );
      expect(pi.endpoint.requestCount).toBe(1);

      const saved = "saved.txt";
      const contents = "from exodus";
      yield* Effect.promise(async () => {
        const absolute = NodePath.join(root, saved);
        await NodeFSP.writeFile(absolute, contents);
        const stat = await NodeFSP.lstat(absolute, { bigint: true });
        noteSelfWrite({
          cwd: root,
          relativePath: saved,
          digest: createHash("sha256").update(contents).digest("hex"),
          mtimeNs: stat.mtimeNs.toString(),
          byteSize: Number(stat.size),
          origin: "bot",
          atMs: Date.now(),
        });
      });
      yield* Effect.sleep("400 millis");
      yield* drainAutomationFeed();
      yield* execution.drain();
      expect(yield* deliveries()).toEqual(woken);
      expect(pi.endpoint.requestCount).toBe(1);
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toEqual([]);
    }).pipe(
      Effect.provide(productionPiLayer(pi)),
      // The fixture calls the admission drain directly, outside the composed scheduler.
      Effect.provide(ServerSettings.layerTest({})),
    );
  }).pipe(Effect.provide(piTestServices)),
);
