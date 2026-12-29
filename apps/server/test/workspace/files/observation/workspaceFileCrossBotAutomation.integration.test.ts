import { makePiTestHarness, piTestServices } from "../../../testkit/pi/piTestHarness.ts";
import { InternalCommandWrites } from "../../../../src/execution/kernel/writeAuthority.ts";
import { layerReaderDatabase } from "../../../testkit/sqlite/SqliteRouting.ts";
import { ObservationProcessGeneration } from "../../../../src/observation/truth/observationStore.ts";
import { DocumentExecutor } from "../../../../src/observation/documentExtensions.ts";
import { expect, it } from "@effect/vitest";
import { GrantBotProjectCommand, RevokeBotProjectCommand } from "@exodus/contracts/access";
import { lookupFormalSource } from "../../../../src/source/reader/SourceReader.ts";
import { SourceAuthorization } from "../../../../src/access/disclosure/SourceAuthorization.ts";
import { openObservationSourceReader } from "../../../../src/observation/truth/observationSourceReader.ts";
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
  SourceId,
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
import * as EffectWorker from "../../../../src/execution/effects/EffectWorker.ts";
import { readObservationLedgerCursor } from "../../../../src/observation/feed/ObservationFeedLive.ts";
import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import { WorkService } from "../../../../src/work/item/workService.ts";
import { ProjectService } from "../../../../src/workspace/project/store/ProjectService.ts";
import {
  workspaceFileFilterDigest,
  workspaceFileTargetKey,
} from "../../../../src/workspace/files/observation/workspaceFileSource.ts";
import { WorkspaceFileWatchReadout } from "../../../../src/workspace/files/observation/workspaceFileWatch.ts";
import { insertBinding, operatorPrincipal } from "../../../access/session/Authorization.testkit.ts";
import { grantObservationWorker } from "../../../automation/delivery/observationWorker.testkit.ts";
import { productionPiLayer } from "../../../testkit/execution/executionRuntime.testkit.ts";

const model = "local-contract/baseline";

const waitFor = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
  waitForExodusCommit(read, ready, "10 seconds");

it.live(
  "keeps paused edits out of workers and restricts the live file report to the granted Bot",
  () =>
    Effect.gen(function* () {
      const pi = yield* makePiTestHarness({
        replies: [{ chunks: [{ text: "Observed the file." }] }],
      });
      yield* pi.instance.snapshot.refresh;
      expect((yield* pi.instance.snapshot.getSnapshot).status).toBe("ready");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "exodus-files-auto-" }),
      );
      const subscriptionId = ObservationSubscriptionId.make("workspace-files-auto");

      // Retain only the test DB across independent production runtime scopes.
      const memo = yield* Layer.makeMemoMap;
      yield* Layer.buildWithMemoMap(layerReaderDatabase, memo, yield* Effect.scope);
      const runtime = productionPiLayer(pi).pipe(Layer.provideMerge(ServerSettings.layerTest({})));
      const boot = (generation: string) =>
        Layer.fromBuild((_, scope) => Layer.buildWithMemoMap(runtime, memo, scope)).pipe(
          Layer.provideMerge(Layer.succeed(ObservationProcessGeneration, generation)),
        );
      const projectId = ProjectId.make("project:workspace-files");
      const threadId = ThreadId.make("thread:workspace-files");

      const setup = yield* Effect.gen(function* () {
        const bots = yield* BotService;
        const projects = yield* ProjectService;
        const orchestrator = yield* InternalCommandWrites;
        const sql = yield* SqlClient.SqlClient;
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
        const other = yield* bots.createBot({
          name: "Other Bot",
          identityColor: "blue",
          defaultModel: { instanceId: pi.instanceId, model, effort: "off" },
        });
        const otherThread = ThreadId.make("thread:other");
        const otherBinding = BindingId.make("binding:other");
        yield* insertBinding({
          bindingId: otherBinding,
          conversationId: other.mainConversation.conversationId,
          botId: other.bot.botId,
          kind: "bot_main",
          projectId: null,
          threadId: otherThread,
        });
        yield* sql`INSERT INTO exodus_current_bindings
        (binding_id, conversation_id, bot_id, binding_kind, version, updated_at)
        VALUES (${otherBinding}, ${other.mainConversation.conversationId}, ${other.bot.botId}, 'bot_main', 1, ${now})`;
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
        yield* orchestrator({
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
            .poll(() => watch.readReceipt(subscriptionId, subscription.version), {
              timeout: 10_000,
            })
            .toMatchObject({ state: "watching" }),
        );
        const ruleId = ObservationRuleId.make("workspace-files-rule");
        const { grantId, audience } = yield* grantObservationWorker({
          id: "grant:workspace-files",
          botId: bot.botId,
          projectId,
          triggers: [BUILTIN_OBSERVATION_SOURCE_KINDS.workspaceFiles],
          allowOfflineCatchup: false,
          allowedReportConversationIds: [mainConversation.conversationId],
          sourceSelectors: [
            {
              ownerKind: "project",
              projectId,
              sourceKind: subscription.sourceKind,
              subscription: {
                subscriptionId,
                ruleId,
                targetKey: subscription.targetKey,
                filterDigest: subscription.filterDigest,
              },
            },
          ],
        });
        const activation = yield* dispatch<"automation.rule.create">({
          command: "automation.rule.create",
          requestId: RequestId.make("watch-and-report"),
          payload: {
            ruleId,
            subscriptionId,
            executorKind: "bot_worker",
            responsibleBotId: bot.botId,
            targetProjectId: projectId,
            workflowName: null,
            grantId: null,
            reportTargetConversationId: mainConversation.conversationId,
            action: {
              schemaVersion: 1,
              executorKind: "bot_worker",
              subject: "Inspect workspace files",
              reportTargetConversationId: mainConversation.conversationId,
              params: {},
              toolIds: [],
              audience,
            },
          },
        });
        if (activation.outcome.kind !== "success") return yield* Effect.die(activation.outcome);
        expect(activation.outcome.value.approvalRequired).toBe(true);
        const rule = activation.outcome.value.rule;
        if (!rule.pendingProposal) return yield* Effect.die("missing proposal");
        const approved = yield* dispatch({
          command: "automation.confirmProposal",
          requestId: RequestId.make("approve-file-rule"),
          expectedVersion: rule.version,
          payload: {
            subscriptionId,
            ruleId: rule.ruleId,
            grantId,
            expectedGrantRevision: Revision.make(1),
            proposalDigest: rule.pendingProposal.proposalDigest,
            proposalRequestId: rule.pendingProposal.requestId,
          },
        });
        expect(approved.outcome.kind).toBe("success");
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
        return {
          bot,
          mainConversation,
          otherThread,
          pausedRevision: paused.outcome.value.subscription.version,
          grantId,
        };
      }).pipe(Effect.provide(boot("setup")));
      // A paused subscription must remain stopped across Host lifetimes. Resume
      // establishes current inventory, rather than replaying edits from either lifetime.
      yield* fs.writeFileString(path.join(root, "paused-offline.txt"), "do not replay either");
      yield* Effect.gen(function* () {
        const watch = yield* WorkspaceFileWatchReadout;
        const sql = yield* SqlClient.SqlClient;
        expect(watch.readReceipt(subscriptionId, setup.pausedRevision)).toBeUndefined();
        const dispatch = yield* makeCommandDispatch(operatorPrincipal);
        const resumed = yield* dispatch<"observation.subscription.resume">({
          command: "observation.subscription.resume",
          requestId: RequestId.make("resume-files"),
          expectedVersion: setup.pausedRevision,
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
          AND json_extract(payload_json, '$.relativePath') IN ('paused.txt', 'paused-offline.txt')`,
        ).toEqual([]);
        yield* drainAutomationFeed();
        yield* makeObservationExecution({
          work: yield* WorkService,
          documents: yield* DocumentExecutor,
        }).drain();
        expect(pi.endpoint.requestCount).toBe(0);
        expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toEqual([]);
        expect(yield* sql`SELECT report_id FROM exodus_automation_reports`).toEqual([]);
        const { bot, mainConversation, grantId, otherThread } = setup;
        yield* EffectWorker.runDaemonWithOptions({ concurrency: 1 }).pipe(Effect.forkScoped);
        const execution = makeObservationExecution({
          work: yield* WorkService,
          documents: yield* DocumentExecutor,
        });
        const filename = "external.txt";
        const body = "external-file-body-must-stay-on-disk";
        yield* fs.writeFileString(path.join(root, filename), body);
        const deliveries = () =>
          sql<{ status: string; channel: string }>`
          SELECT status, channel FROM exodus_observation_deliveries
          WHERE subscription_id = ${subscriptionId}
          ORDER BY rowid
        `;
        yield* waitFor(deliveries(), (rows) =>
          rows.some(
            (row) => row.channel === "worker_execution" && row.status !== "suppressed_offline",
          ),
        );
        yield* drainAutomationFeed();
        yield* execution.drain();
        const woken = yield* waitFor(deliveries(), (rows) =>
          rows.some((row) => row.channel === "worker_execution" && row.status === "admitted"),
        );
        expect(
          woken.filter((row) => row.channel === "worker_execution").map((row) => row.status),
        ).toEqual(["admitted"]);
        const reports = sql`SELECT delivery_status AS status, target_conversation_id AS target, responsible_bot_id AS bot FROM exodus_automation_reports`;
        yield* waitFor(reports, (rows) => rows.length > 0);
        yield* drainAutomationFeed();
        yield* execution.drain();
        expect(yield* reports).toEqual([
          { status: "delivered", target: mainConversation.conversationId, bot: bot.botId },
        ]);
        expect(pi.endpoint.requestCount).toBe(1);
        const [event] = yield* sql<{ sourceId: string; revision: number }>`
        SELECT source_id AS sourceId, source_revision AS revision FROM exodus_observation_events
        WHERE subscription_id = ${subscriptionId} AND is_baseline = 0
          AND json_extract(payload_json, '$.relativePath') = ${filename}`;
        if (!event) return yield* Effect.die("missing source");
        expect(pi.endpoint.requests[0]?.rawBody).toContain(event.sourceId);
        expect(pi.endpoint.requests[0]?.rawBody).not.toContain(body);
        const authorization = yield* SourceAuthorization;
        const caller = yield* authorization.readLiveCallerByThread(threadId);
        if (!caller) return yield* Effect.die("missing caller");
        const reader = yield* openObservationSourceReader(caller);
        const pull = {
          sourceRef: SourceId.make(event.sourceId),
          revision: Revision.make(event.revision),
          cursor: null,
          limit: 1000,
        };
        const page = yield* reader.read(pull);
        expect(page.kind).toBe("page");
        expect(JSON.stringify(page)).toContain(filename);
        expect(JSON.stringify(page)).not.toContain(body);

        const otherCaller = yield* authorization.readLiveCallerByThread(otherThread);
        if (!otherCaller) return yield* Effect.die("missing second live caller");
        const otherReader = yield* openObservationSourceReader(otherCaller);
        // Project-scoped file metadata and a Bot-private report have different audiences.
        const sharedEvent = yield* otherReader.read(pull);
        expect(sharedEvent.kind).toBe("page");
        expect(JSON.stringify(sharedEvent)).toContain(filename);
        expect(JSON.stringify(sharedEvent)).not.toContain(body);
        const [report] = yield* sql<{
          sourceId: string;
        }>`SELECT source_id AS sourceId FROM exodus_automation_reports`;
        if (!report) return yield* Effect.die("missing report");
        const card = {
          ...pull,
          sourceRef: SourceId.make(report.sourceId),
          revision: Revision.make(1),
        };
        expect(yield* lookupFormalSource(card.sourceRef)).toMatchObject({
          owner: { kind: "bot_private", botId: bot.botId },
          locator: { kind: "automation_report", ruleId: "workspace-files-rule" },
        });
        expect(yield* reader.read(card)).toMatchObject({
          kind: "page",
          text: expect.stringContaining("Observed the file."),
        });
        expect(yield* otherReader.read(card)).toEqual({ kind: "unauthorized" });
        const blocked = yield* dispatch({
          command: RevokeBotProjectCommand,
          requestId: RequestId.make("remove-other-observer"),
          expectedVersion: null,
          payload: { botId: otherCaller.botId, projectId, reason: "Revoke default project read" },
        });
        expect(blocked.outcome.kind).toBe("success");
        expect(yield* otherReader.read(pull)).toEqual({ kind: "unauthorized" });
        expect(yield* otherReader.read(card)).toEqual({ kind: "unauthorized" });
        const revoked = yield* dispatch({
          command: "automation.revokeGrant",
          requestId: RequestId.make("revoke-file-automation"),
          expectedVersion: Revision.make(1),
          payload: { grantId, botId: bot.botId, projectId },
        });
        expect(revoked.outcome.kind).toBe("success");
        yield* fs.writeFileString(path.join(root, "after.txt"), "still observed");
        yield* waitFor(
          sql`SELECT event_id FROM exodus_observation_events WHERE subscription_id = ${subscriptionId}
        AND json_extract(payload_json, '$.relativePath') = 'after.txt'`,
          (rows) => rows.length > 0,
        );
        yield* drainAutomationFeed();
        yield* execution.drain();
        expect((yield* deliveries()).filter((row) => row.status === "admitted")).toHaveLength(1);
        expect((yield* deliveries()).at(-1)?.status).toBe("denied_auth");
        expect(yield* reports).toHaveLength(1);
        const denied = yield* dispatch({
          command: RevokeBotProjectCommand,
          requestId: RequestId.make("remove-project"),
          expectedVersion: Revision.make(1),
          payload: { botId: bot.botId, projectId, reason: "stop disclosure" },
        });
        expect(denied.outcome.kind).toBe("success");
        expect(yield* reader.read(pull)).toEqual({ kind: "unauthorized" });
        expect(pi.endpoint.requestCount).toBe(1);
        expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(boot("resume")));
    }).pipe(Effect.provide(piTestServices)),
);
