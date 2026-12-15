import { expect, it } from "@effect/vitest";
import { GrantBotProjectCommand } from "@exodus/contracts/access";
import { ObservationSubscriptionCreateCommand } from "@exodus/contracts/observation";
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
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { waitForExodusCommit } from "../../../testkit/execution/waitForExodusCommit.testkit.ts";
import * as SqlClient from "effect/sql/SqlClient";

import { drainAutomationFeed } from "../../../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../../../src/automation/delivery/observationExecution.ts";
import { BotService } from "../../../../src/bot/identity/BotService.ts";
import { makeCommandDispatch } from "../../../../src/composition/runtime/CommandDispatch.ts";
import * as EffectWorker from "../../../../src/execution/engine/effects/EffectWorker.ts";
import { OrchestratorV2 } from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import { createRuleInTx } from "../../../../src/observation/truth/observationStore.ts";
import { readObservationLedgerCursor } from "../../../../src/observation/feed/ObservationFeedLive.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import { WorkService } from "../../../../src/work/item/workService.ts";
import { ProjectService } from "../../../../src/workspace/project/store/ProjectService.ts";
import * as KnownWorkspaces from "../../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import {
  workspaceFileFilterDigest,
  workspaceFileTargetKey,
} from "../../../../src/workspace/files/observation/workspaceFileSource.ts";
import { CurrentFileSource } from "../../../../src/workspace/files/observation/workspaceFilePreview.ts";
import { WorkspaceFileWatchReadout } from "../../../../src/workspace/files/observation/workspaceFileWatch.ts";
import { operatorPrincipal } from "../../../access/session/Authorization.testkit.ts";
import { grantObservationWorker } from "../../../automation/delivery/observationWorker.testkit.ts";
import { productionPiLayer } from "../../../testkit/execution/executionRuntime.testkit.ts";
import { makePiTestHarness, piTestServices } from "../../../testkit/pi/piTestHarness.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/engine/projection/ProjectionStore.ts";

const model = "local-contract/baseline";

const waitFor = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
  waitForExodusCommit(read, ready, "10 seconds");

it.live("starts an independent worker for an external file change and does not wake Main", () =>
  Effect.gen(function* () {
    const received = Promise.withResolvers<void>();
    const pi = yield* makePiTestHarness({
      replies: [
        {
          chunks: [{ text: "Observed the file." }],
          beforeReply: () => {
            received.resolve();
            return Promise.resolve();
          },
        },
      ],
    });
    yield* pi.instance.snapshot.refresh;
    expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "exodus-files-auto-" }),
    );
    const writerLayer = WorkspaceFileSystem.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          WorkspacePaths.layer,
          WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer)),
          Layer.succeed(KnownWorkspaces.KnownWorkspaces, {
            contains: (realPath) => Effect.succeed(realPath === root),
            assertContains: (cwd) =>
              cwd === root
                ? Effect.void
                : Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
          }),
        ),
      ),
    );
    const subscriptionId = ObservationSubscriptionId.make("workspace-files-auto");
    yield* Effect.gen(function* () {
      yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
      const work = yield* WorkService;
      const execution = makeObservationExecution({ work });
      const bots = yield* BotService;
      const projects = yield* ProjectService;
      const orchestrator = yield* OrchestratorV2;
      const projectionReads = yield* ProjectionStoreV2;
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
      const dispatch = yield* makeCommandDispatch(operatorPrincipal);
      const granted = yield* dispatch({
        requestId: RequestId.make(GrantBotProjectCommand),
        command: GrantBotProjectCommand,
        expectedVersion: null,
        payload: { botId: bot.botId, projectId, reason: "Workspace file observation" },
      });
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
      const created = yield* dispatch<typeof ObservationSubscriptionCreateCommand>({
        command: ObservationSubscriptionCreateCommand,
        requestId: RequestId.make("create-workspace-file-watch"),
        payload: {
          subscriptionId,
          sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles,
          targetKey: workspaceFileTargetKey(config),
          credentialScopeKey: projectId,
          filterDigest: workspaceFileFilterDigest(config),
          ownerKind: "project",
          ownerId: projectId,
          projectId,
        },
      });
      if (created.outcome.kind !== "success") return yield* Effect.die(created.outcome);
      const { subscription } = created.outcome.value;
      const watch = yield* WorkspaceFileWatchReadout;
      yield* Effect.promise(() =>
        expect
          .poll(() => watch.readReceipt(subscriptionId, subscription.version), { timeout: 10_000 })
          .toMatchObject({ state: "watching" }),
      );
      yield* fs.writeFileString(path.join(root, "quiet.txt"), "no rule");
      const quiet = yield* waitFor(
        sql<{ sourceId: string }>`SELECT source_id AS sourceId FROM exodus_observation_events
          WHERE subscription_id = ${subscriptionId} AND payload_json LIKE '%quiet.txt%'`,
        (rows) => rows.length > 0,
      );
      expect(quiet[0]?.sourceId).toBeTruthy();
      const eventIds = sql<{
        sourceId: string;
      }>`SELECT source_id AS sourceId FROM exodus_observation_events
        WHERE subscription_id = ${subscriptionId} ORDER BY source_id`;
      const beforeRead = yield* eventIds;
      const current = yield* CurrentFileSource;
      const target = { projectId, directory: root, relativePath: "quiet.txt" };
      expect(yield* current.read(target)).toMatchObject({ state: "available", byteSize: 7 });
      expect(yield* current.read({ ...target, projectId: ProjectId.make("unmanaged") })).toEqual({
        state: "not_authorized",
      });
      expect(yield* eventIds).toEqual(beforeRead);
      yield* drainAutomationFeed();
      yield* execution.drain();
      expect(pi.endpoint.requestCount).toBe(0);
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
      const paused = yield* dispatch<"observation.subscription.pause">({
        command: "observation.subscription.pause",
        requestId: RequestId.make("pause-files"),
        expectedVersion: subscription.version,
        payload: { subscriptionId },
      });
      if (paused.outcome.kind !== "success") return yield* Effect.die(paused.outcome);
      expect(
        (yield* readObservationLedgerCursor(subscriptionId))?.historyGap?.gapThroughAt,
      ).toBeNull();
      yield* fs.writeFileString(path.join(root, "paused.txt"), "do not replay");
      const resumed = yield* dispatch<"observation.subscription.resume">({
        command: "observation.subscription.resume",
        requestId: RequestId.make("resume-files"),
        expectedVersion: paused.outcome.value.subscription.version,
        payload: { subscriptionId },
      });
      if (resumed.outcome.kind !== "success") return yield* Effect.die(resumed.outcome);
      const revision = resumed.outcome.value.subscription.version;
      yield* Effect.promise(() =>
        expect
          .poll(() => watch.readReceipt(subscriptionId, revision), { timeout: 10_000 })
          .toMatchObject({ state: "watching" }),
      );
      expect(
        (yield* readObservationLedgerCursor(subscriptionId))?.historyGap?.gapThroughAt,
      ).toBeTruthy();
      expect(
        yield* sql`SELECT source_id FROM exodus_observation_events
        WHERE subscription_id = ${subscriptionId} AND is_baseline = 0
          AND payload_json LIKE '%paused.txt%'`,
      ).toEqual([]);
      yield* drainAutomationFeed();
      yield* execution.drain();
      expect(pi.endpoint.requestCount).toBe(0);
      pi.endpoint.enqueue({ chunks: [{ text: "Observed the file." }] });
      yield* fs.writeFileString(path.join(root, "external.txt"), "outside");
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
      expect((yield* projectionReads.getThreadProjection(threadId)).runs).toEqual([]);
      yield* Effect.promise(() => received.promise).pipe(Effect.timeout("10 seconds"));
      expect(pi.endpoint.requestCount).toBe(1);

      const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const saved = "saved.txt";
      yield* workspace.writeFile({
        cwd: root,
        relativePath: saved,
        contents: "from exodus",
        origin: "bot",
        expectedAbsent: true,
      });
      expect(yield* fs.readFileString(path.join(root, saved))).toBe("from exodus");
      yield* waitFor(
        sql<{ origin: string }>`
          SELECT json_extract(state_json, '$.origin') AS origin
          FROM exodus_observation_entities
          WHERE subscription_id = ${subscriptionId}
            AND json_extract(state_json, '$.relativePath') = ${saved}
        `,
        (rows) => rows.some((row) => row.origin === "exodus_write"),
      );
      yield* drainAutomationFeed();
      yield* execution.drain();
      expect(yield* deliveries()).toEqual(woken);
      expect(pi.endpoint.requestCount).toBe(1);
      expect((yield* projectionReads.getThreadProjection(threadId)).runs).toEqual([]);
    }).pipe(
      Effect.provide(
        writerLayer.pipe(
          Layer.provideMerge(productionPiLayer(pi)),
          // The fixture runs the admission drain directly, outside the composed scheduler.
          Layer.provideMerge(ServerSettings.layerTest({})),
        ),
      ),
    );
  }).pipe(Effect.provide(piTestServices)),
);
