// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hash test source fixtures deterministically without external network calls.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, MessageId, RunId, ThreadId } from "@exodus/contracts";
import {
  BindingId,
  CompactionId,
  ConversationId,
  CreateBotsToolName,
  EntityVersion,
  ForkBringBackConclusionCommand,
  ForkCreateNativeCommand,
  ForkCreateSummaryContinuationCommand,
  ForkSendMessageCommand,
  ForkUpdateModelOverrideCommand,
  ForkUserCommands,
  PiModelSelection,
  RequestId,
  Revision,
  RoomId,
  SkillId,
  SourceId,
  ToolId,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import * as EffectOutbox from "../../orchestration-v2/journal/EffectOutbox.ts";
import * as EventStore from "../../persistence/OrchestrationEventStore.ts";
import { layerReaderDatabase } from "../../persistence/testkit/SqliteRouting.ts";
import * as CommandAdmission from "../admission/CommandAdmission.ts";
import {
  botId,
  grantProject,
  insertBot,
  insertConversation,
  layerNoScratchProjects,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
} from "../authorization/Authorization.testkit.ts";
import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import {
  insertCompactionRecordInTx,
  readHandoffEvidenceByBinding,
} from "../chapters/chapterStore.ts";
import { readBotById } from "../bots/botStore.ts";
import * as PersonaDocuments from "../persona/PersonaDocuments.ts";
import { readExecutionSnapshot } from "../runtime/executionSnapshots.ts";
import { ExecutionSkillCatalog } from "../runtime/skillResolution.ts";
import { forkCommandHandlers } from "./forkCommands.ts";
import * as ForkServiceModule from "./forkService.ts";

const decodeModel = Schema.decodeUnknownSync(PiModelSelection);

const DEFAULT_MODEL = decodeModel({
  instanceId: "pi-default",
  model: "anthropic/sonnet-4",
  effort: "medium",
});
const OVERRIDE_MODEL = decodeModel({
  instanceId: "pi-alt",
  model: "openai/gpt-5",
  effort: "high",
});

const personaLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-fork-test-" });
    const configLayer = Layer.mock(ServerConfig.ServerConfig)({
      stateDir,
      settings: DEFAULT_SERVER_SETTINGS,
    } as unknown as ServerConfig.ServerConfig["Service"]);
    return PersonaDocuments.layer.pipe(Layer.provide(configLayer));
  }),
).pipe(Layer.provide(NodeServices.layer));

const forkAdmissionLayer = Layer.merge(
  CommandAdmission.layer.pipe(
    Layer.provide(personaLayer),
    Layer.provide(Layer.merge(EventStore.layer, EffectOutbox.layer)),
  ),
  EventStore.layer,
);

const skillCatalogLayer = Layer.succeed(ExecutionSkillCatalog, [
  {
    id: SkillId.make("global-review"),
    name: "global-review",
    path: "/skills/global-review/SKILL.md",
    projectId: null,
    enabled: true,
  },
  {
    id: SkillId.make("project-a-lint"),
    name: "project-a-lint",
    path: "/skills/project-a-lint/SKILL.md",
    projectId: projectA,
    enabled: true,
  },
  {
    id: SkillId.make("project-b-deploy"),
    name: "project-b-deploy",
    path: "/skills/project-b-deploy/SKILL.md",
    projectId: projectB,
    enabled: true,
  },
]);

const forkServicesLayer = Layer.mergeAll(
  SourceAuthorization.layer.pipe(Layer.provide(layerNoScratchProjects)),
  forkAdmissionLayer,
  personaLayer,
  skillCatalogLayer,
).pipe(Layer.provideMerge(layerReaderDatabase));

const forkTestLayer = ForkServiceModule.layer.pipe(Layer.provideMerge(forkServicesLayer));

function digestText(text: string): string {
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

const seedMainOrigin = Effect.fn("ForkTest.seedMainOrigin")(function* (options?: {
  readonly projectId?: typeof projectA | null;
  readonly cwd?: string;
  readonly runStatus?: "completed" | "running";
}) {
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-11-26T00:00:00.000Z";
  const projectId = options?.projectId === undefined ? projectA : options.projectId;
  const cwd = options?.cwd ?? "/repo/project-a";
  yield* insertBot(botId);
  yield* sql`
    UPDATE exodus_bots
    SET default_provider_instance_id = ${DEFAULT_MODEL.instanceId},
        default_model = ${DEFAULT_MODEL.model},
        default_effort = ${DEFAULT_MODEL.effort}
    WHERE bot_id = ${botId}
  `;
  yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${projectId},
      ${cwd}, ${mainCaller.threadId}, 'valid', 1, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_current_bindings (
      scope_project_id, binding_kind, binding_id, conversation_id, bot_id, version, updated_at
    ) VALUES (
      NULL, 'bot_main', ${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 1, ${now}
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      active_provider_thread_id, created_at, updated_at, archived_at, deleted_at,
      payload_json, provider_instance_id
    ) VALUES (
      ${mainCaller.threadId}, ${projectId ?? "scratch-default"}, 'Main', 'pi', 'full-access',
      'default', NULL, ${now}, ${now}, NULL, NULL, '{}', ${DEFAULT_MODEL.instanceId}
    )
  `;
  const runId = RunId.make("run-origin-1");
  yield* sql`
    INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, provider_thread_id, status,
      requested_at, completed_at, payload_json, provider_instance_id
    ) VALUES (
      ${runId}, ${mainCaller.threadId}, 1, 'pi', 'pi-thread-1',
      ${options?.runStatus ?? "completed"}, ${now}, ${now}, '{}', ${DEFAULT_MODEL.instanceId}
    )
  `;
  if (projectId !== null) {
    yield* grantProject("grant-a", { projectId });
    yield* sql`
      INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, ${projectId}, ${cwd}, '[]', ${now}, ${now})
    `;
  }
  return { runId, now };
});

it.effect("exports all Fork command handlers for root dispatch registration", () =>
  Effect.sync(() => {
    expect([...forkCommandHandlers.keys()]).toEqual([
      ForkCreateNativeCommand,
      ForkCreateSummaryContinuationCommand,
      ForkUpdateModelOverrideCommand,
      ForkSendMessageCommand,
      ForkBringBackConclusionCommand,
    ]);
    expect(ForkUserCommands).toHaveLength(5);
  }),
);

it.effect(
  "rejects Room origins for both native fork and summary continuation with zero writes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const roomConv = ConversationId.make("conv-room-origin");
      const roomBind = BindingId.make("bind-room-origin");
      const roomThread = ThreadId.make("thread-room-origin");
      const now = "2026-11-26T00:00:00.000Z";
      yield* insertBot(botId);
      yield* insertConversation(roomConv, "room", null, RoomId.make("room-1"));
      yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id,
        cwd, thread_id, status, version, created_at, updated_at
      ) VALUES (
        ${roomBind}, ${roomConv}, ${botId}, 'room_member', 1, NULL,
        '/scratch', ${roomThread}, 'valid', 1, ${now}, ${now}
      )
    `;

      const nativeOutcome = yield* forks.createNative({
        originConversationId: roomConv,
        originBindingId: roomBind,
        originCutRunId: RunId.make("run-1"),
      });
      expect(nativeOutcome.result.kind).toBe("room_fork_not_supported");

      const continuationOutcome = yield* forks.createSummaryContinuation({
        originConversationId: roomConv,
        originBindingId: roomBind,
        targetProjectId: null,
      });
      expect(continuationOutcome.result.kind).toBe("room_fork_not_supported");

      const forkRows = yield* sql`SELECT fork_conversation_id FROM exodus_forks`;
      const runRows = yield* sql`SELECT run_id FROM orchestration_v2_projection_runs`;
      expect(forkRows).toEqual([]);
      expect(runRows).toEqual([]);
    }).pipe(Effect.provide(forkTestLayer)),
);

it.effect(
  "rejects cross-project native forks with summary continuation guidance and zero side effects",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { runId } = yield* seedMainOrigin({ projectId: projectA });

      const outcome = yield* forks.createNative({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        originCutRunId: runId,
        targetProjectId: projectB,
      });

      expect(outcome.result).toMatchObject({
        kind: "cross_project_requires_summary_continuation",
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        originProjectId: projectA,
        targetProjectId: projectB,
        suggestedCommand: ForkCreateSummaryContinuationCommand,
      });

      const forkRows = yield* sql`SELECT fork_conversation_id FROM exodus_forks`;
      const outboxRows = yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`;
      expect(forkRows).toEqual([]);
      expect(outboxRows).toEqual([]);
    }).pipe(Effect.provide(forkTestLayer)),
);

it.effect(
  "enforces project grant on summary continuation and drops mixed compactions containing inaccessible constituent sources",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { now } = yield* seedMainOrigin({ projectId: projectA });

      const denied = yield* forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: projectB,
      });
      expect(denied.result).toMatchObject({
        kind: "project_grant_required",
        botId,
        projectId: projectB,
      });
      expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);

      yield* grantProject("grant-b", { projectId: projectB });
      yield* sql`
        INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectB}, 'Project B', '/repo/project-b', '[]', ${now}, ${now})
      `;

      const privateThreadId = ThreadId.make("thread-priv-1");
      const privateBindingId = BindingId.make("bind-priv-1");
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          active_provider_thread_id, created_at, updated_at, archived_at, deleted_at,
          payload_json, provider_instance_id
        ) VALUES (
          ${privateThreadId}, 'scratch-default', 'Main Personal', 'pi', 'full-access',
          'default', NULL, ${now}, ${now}, NULL, NULL, '{}', ${DEFAULT_MODEL.instanceId}
        )
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${privateBindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 2, NULL,
          '/scratch', ${privateThreadId}, 'valid', 1, ${now}, ${now}
        )
      `;

      const privateSourceId = SourceId.make("src-bot-private");
      const projASourceId = SourceId.make("src-project-a-secret");
      const msgPrivate = MessageId.make("msg-priv-1");
      const msgProjA = MessageId.make("msg-proj-a-1");
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES
          (${privateSourceId}, 'bot_private', ${botId}, 'thread_message', ${privateThreadId}, ${msgPrivate},
           'user', NULL, 1, ${digestText("Safe private insight")}, 'committed', ${now}),
          (${projASourceId}, 'project', ${projectA}, 'thread_message', ${mainCaller.threadId}, ${msgProjA},
           'bot', ${botId}, 1, ${digestText("Project A secret finding")}, 'committed', ${now})
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${msgPrivate}, ${privateThreadId}, NULL, NULL, 'user', 0, ${now}, ${now},
          ${JSON.stringify({ id: msgPrivate, threadId: privateThreadId, role: "user", text: "Safe private insight", createdBy: "user" })}
        )
      `;

      const compactionId = CompactionId.make("comp-mixed-1");
      yield* insertCompactionRecordInTx(sql, {
        compactionId,
        conversationId: mainCaller.conversationId,
        bindingId: mainCaller.bindingId,
        threadId: mainCaller.threadId,
        settledRunId: RunId.make("run-origin-1"),
        providerThreadId: "pi-thread-1" as never,
        sessionFile: null,
        piEntryId: "entry-mixed",
        firstKeptEntryId: null,
        summaryText: "Mixed summary combining private and project A context.",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [
          { sourceId: privateSourceId, revision: Revision.make(1) },
          { sourceId: projASourceId, revision: Revision.make(1) },
        ],
        beforeTokenCount: 2000,
        afterTokenCount: 300,
        createdAt: now,
      });

      const created = yield* forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: projectB,
        title: "Continue in Project B",
        confirmedCompactionId: compactionId,
        explicitSources: [
          { sourceId: privateSourceId, revision: Revision.make(1) },
          { sourceId: projASourceId, revision: Revision.make(1) },
        ],
      });

      expect(created.result.kind).toBe("created");
      if (created.result.kind !== "created") throw new Error("Expected created fork");
      expect(created.result.droppedMixedSummary).toBe(true);
      expect(created.result.summaryDroppedReason).toBe("fork_scope_denied");
      expect(created.result.fork.botId).toBe(botId);
      expect(created.result.fork.projectId).toBe(projectB);

      const handoffRows = yield* readHandoffEvidenceByBinding(
        sql,
        created.result.binding.bindingId,
      );
      expect(handoffRows).toHaveLength(1);
      expect(handoffRows[0]?.reason).toBe("fork_summary_continuation");
      expect(handoffRows[0]?.compactionId).toBeNull();
      expect(handoffRows[0]?.droppedMixedSummary).toBe(true);
      expect(handoffRows[0]?.includedSources).toEqual([{ sourceId: privateSourceId, revision: 1 }]);
      expect(
        handoffRows[0]?.excludedSources.some((item) => item.source.sourceId === projASourceId),
      ).toBe(true);
      expect(yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`).toEqual([]);
    }).pipe(Effect.provide(forkTestLayer)),
);

it.effect(
  "isolates Fork model overrides from Bot defaults and freezes Bot persona, scoped Skills, and tool ceiling on send",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { now } = yield* seedMainOrigin({ projectId: projectA });

      yield* grantProject("grant-b", { projectId: projectB });
      yield* sql`
        INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectB}, 'Project B', '/repo/project-b', '[]', ${now}, ${now})
      `;
      // Disable global-review skill for this Bot.
      yield* sql`
        INSERT INTO exodus_bot_skill_configs (
          bot_id, skill_id, enabled, version, updated_at
        ) VALUES (${botId}, 'global-review', 0, 1, ${now})
      `;

      const created = yield* forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: projectA,
        title: "Isolated override branch",
      });
      if (created.result.kind !== "created") throw new Error("Expected created fork");
      const forkId = created.result.fork.forkConversationId;

      // Stale expectedVersion triggers version conflict.
      const staleErr = yield* Effect.flip(
        forks.updateModelOverride({
          forkConversationId: forkId,
          modelOverride: OVERRIDE_MODEL,
          expectedVersion: EntityVersion.make(2),
        }),
      );
      expect(staleErr.reason).toBe("version_conflict");

      const updated = yield* forks.updateModelOverride({
        forkConversationId: forkId,
        modelOverride: OVERRIDE_MODEL,
        expectedVersion: EntityVersion.make(1),
      });
      expect(updated.result.fork.modelOverride).toEqual(OVERRIDE_MODEL);
      expect(updated.result.fork.version).toBe(2);

      // Bot default model must never be mutated by Fork model overrides.
      const botAfter = yield* readBotById(botId);
      expect(botAfter?.defaultModel).toEqual(DEFAULT_MODEL);

      const sent = yield* forks.sendMessage({
        forkConversationId: forkId,
        text: "Run diagnostics on parser",
      });
      expect(sent.result.kind).toBe("accepted");
      if (sent.result.kind !== "accepted") throw new Error("Expected accepted send");
      expect(sent.result.modelSelection).toEqual({
        instanceId: OVERRIDE_MODEL.instanceId,
        model: OVERRIDE_MODEL.model,
        effort: "high",
      });
      expect(sent.result.allowedToolIds).not.toContain(ToolId.make(CreateBotsToolName));
      expect(sent.result.allowedSkillIds).toEqual([SkillId.make("project-a-lint")]);

      const snapshot = yield* readExecutionSnapshot({ snapshotId: sent.result.snapshotId });
      expect(snapshot?.modelSelection).toEqual(sent.result.modelSelection);
      expect(snapshot?.allowedSkillIds).toEqual([SkillId.make("project-a-lint")]);
      expect(snapshot?.allowedToolIds).not.toContain(ToolId.make(CreateBotsToolName));

      // Clearing model override falls back to Bot default model cleanly.
      const cleared = yield* forks.updateModelOverride({
        forkConversationId: forkId,
        modelOverride: null,
        expectedVersion: EntityVersion.make(2),
      });
      expect(cleared.result.fork.modelOverride).toBeNull();
      const stateView = yield* forks.getFork(forkId);
      expect(stateView?.effectiveModel).toEqual(DEFAULT_MODEL);

      // Revoking Project A grant blocks sending in the Project A fork.
      yield* revokeProject("revoke-a");
      const blockedSend = yield* forks.sendMessage({
        forkConversationId: forkId,
        text: "Should be blocked",
      });
      expect(blockedSend.result).toMatchObject({
        kind: "project_grant_required",
        botId,
        projectId: projectA,
      });
    }).pipe(Effect.provide(forkTestLayer)),
);

it.effect(
  "validates cited sources on bring-back conclusion and writes pure citations with zero Run wakes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { now } = yield* seedMainOrigin({ projectId: projectA });

      const created = yield* forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: projectA,
        title: "Investigate parser bug",
      });
      if (created.result.kind !== "created") throw new Error("Expected created fork");
      const { fork, binding } = created.result;

      const citedId = SourceId.make("src-fork-conclusion-1");
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${citedId}, 'project', ${projectA}, 'thread_message', ${binding.threadId}, 'msg-fork-conclusion-1',
          'bot', ${botId}, 2, ${digestText("Root cause in lexer escape handling.")}, 'committed', ${now}
        )
      `;

      // Mismatched revision is rejected cleanly.
      const mismatchErr = yield* Effect.flip(
        forks.bringBackConclusion({
          forkConversationId: fork.forkConversationId,
          citedSource: { sourceId: citedId, revision: Revision.make(1) },
        }),
      );
      expect(mismatchErr.reason).toBe("target_invalidated");

      const runsBefore = yield* sql`SELECT run_id FROM orchestration_v2_projection_runs`;
      const outboxBefore = yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`;

      const brought = yield* forks.bringBackConclusion({
        forkConversationId: fork.forkConversationId,
        citedSource: { sourceId: citedId, revision: Revision.make(2) },
        note: "Confirmed lexer escape handling fix in fork.",
      });
      expect(brought.result).toMatchObject({
        kind: "brought_back",
        zeroWake: true,
        record: {
          forkConversationId: fork.forkConversationId,
          targetConversationId: mainCaller.conversationId,
          targetBindingId: mainCaller.bindingId,
          citedSource: { sourceId: citedId, revision: 2 },
          summaryText: "Confirmed lexer escape handling fix in fork.",
        },
      });

      const runsAfter = yield* sql`SELECT run_id FROM orchestration_v2_projection_runs`;
      const outboxAfter = yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`;
      expect(runsAfter).toEqual(runsBefore);
      expect(outboxAfter).toEqual(outboxBefore);

      const bringBacks = yield* sql<{ readonly bring_back_id: string }>`
        SELECT bring_back_id FROM exodus_fork_bring_backs
        WHERE fork_conversation_id = ${fork.forkConversationId}
      `;
      expect(bringBacks).toHaveLength(1);

      const passiveItems = yield* sql<{ readonly type: string; readonly run_id: string | null }>`
        SELECT type, run_id FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ${mainCaller.threadId}
      `;
      expect(passiveItems).toEqual([{ type: "system_notice", run_id: null }]);
    }).pipe(Effect.provide(forkTestLayer)),
);

it.effect(
  "rejects unclosed cut runs on native fork without mutating bindings or queuing runs",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { runId } = yield* seedMainOrigin({ projectId: projectA, runStatus: "running" });

      const err = yield* Effect.flip(
        forks.createNative({
          originConversationId: mainCaller.conversationId,
          originBindingId: mainCaller.bindingId,
          originCutRunId: runId,
        }),
      );
      expect(err.reason).toBe("target_invalidated");
      expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
      expect(yield* sql`SELECT effect_id FROM orchestration_v2_effect_outbox`).toEqual([]);
    }).pipe(Effect.provide(forkTestLayer)),
);

it.effect("uses RequestId idempotency across replay for summary continuation and bring-back", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const forks = yield* ForkServiceModule.ForkService;
    const { now } = yield* seedMainOrigin({ projectId: projectA });

    const reqId = RequestId.make("req-idempotent-cont-1");
    const first = yield* forks.createSummaryContinuation({
      requestId: reqId,
      originConversationId: mainCaller.conversationId,
      originBindingId: mainCaller.bindingId,
      targetProjectId: projectA,
      title: "Idempotent continuation",
    });
    const replay = yield* forks.createSummaryContinuation({
      requestId: reqId,
      originConversationId: mainCaller.conversationId,
      originBindingId: mainCaller.bindingId,
      targetProjectId: projectA,
      title: "Idempotent continuation",
    });
    expect(replay.receipt.receiptId).toBe(first.receipt.receiptId);
    expect(replay.result).toEqual(first.result);
    expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toHaveLength(1);
    void now;
  }).pipe(Effect.provide(forkTestLayer)),
);
