// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hash test source fixtures deterministically without external network calls.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, type ServerProvider } from "@exodus/contracts/host";
import { OrchestrationMessageContext } from "@exodus/contracts/content";
import {
  MessageId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  TurnItemId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  PiModelSelection,
  RequestId,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  CompactionId,
  ForkCreateSummaryContinuationCommand,
  ForkSendMessageCommand,
  ForkUpdateModelOverrideCommand,
  ForkUserCommands,
  MainSendCommand,
} from "@exodus/contracts/conversation";
import { CreateBotsToolName } from "@exodus/contracts/bot";
import { ExecutionSnapshotId, SkillId, ToolId } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { BindingExecution } from "../../../src/execution/kernel/BindingExecution.ts";
import * as EventSink from "../../../src/execution/commit/EventSink.ts";
import * as EffectOutbox from "../../../src/execution/outbox/EffectOutbox.ts";
import * as RuntimePolicy from "../../../src/execution/binding/executionStart.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as CommandAdmission from "../../../src/execution/binding/CommandAdmission.ts";
import {
  layerCommandHandlers,
  makeCommandDispatch,
} from "../../../src/composition/runtime/CommandDispatch.ts";
import { layerSnapshotPersonaVersions } from "../../../src/composition/runtime/runtimePorts.ts";
import {
  botId,
  grantProject,
  insertBot,
  insertConversation,
  layerAccessPorts,
  layerNoScratchProjects,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import {
  insertCompactionRecordInTx,
  readHandoffEvidenceByBinding,
} from "../../../src/conversation/chapter/chapterStore.ts";
import { readBotById } from "../../../src/bot/identity/botStore.ts";
import { persistHandoffIntentInTx } from "../../../src/conversation/handoff/handoffEvidence.ts";
import { prepareSegmentHandoffDelivery } from "../../../src/conversation/handoff/handoffService.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import { ExecutionSkillCatalog } from "../../../src/execution/binding/skillResolution.ts";
import * as TimelineQuery from "../../../src/conversation/timeline/timelineQuery.ts";
import * as ForkServiceModule from "../../../src/conversation/fork/forkService.ts";
import { readForkConclusionSource } from "../../../src/conversation/fork/forkConclusionSource.ts";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import * as MainRuntime from "../../../src/conversation/main/ExodusRuntimeAdapter.ts";
import { projectComposerContextForProvider } from "@exodus/shared/composerContextReferences";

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

const readyProviders = [DEFAULT_MODEL, OVERRIDE_MODEL].map((selection): ServerProvider => ({
  instanceId: selection.instanceId,
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-11-26T00:00:00.000Z",
  models: [{ slug: selection.model, name: selection.model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
}));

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

const forkSnapshotPersonas = layerSnapshotPersonaVersions.pipe(Layer.provide(personaLayer));

const forkAdmissionLayer = Layer.mergeAll(
  CommandAdmission.layer.pipe(
    Layer.provide(forkSnapshotPersonas),
    Layer.provide(Layer.merge(EventStore.layer, EffectOutbox.layer)),
  ),
  forkSnapshotPersonas,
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

const forkAccessPorts = layerAccessPorts.pipe(
  Layer.provide(Layer.merge(forkAdmissionLayer, layerNoScratchProjects)),
);

const forkServicesLayer = Layer.mergeAll(
  SourceAuthorization.layer.pipe(Layer.provide(forkAccessPorts)),
  forkAccessPorts,
  forkAdmissionLayer,
  personaLayer,
  skillCatalogLayer,
  ProjectStore.layer,
  TimelineQuery.layer,
  EventSink.layer.pipe(Layer.provide(Layer.merge(EventStore.layer, ProjectionStore.layer))),
  NodeServices.layer,
  Layer.mock(BindingExecution)({}),
  Layer.mock(ProviderInstanceRegistry)({
    getInstance: (id) =>
      Effect.sync(() => {
        const provider = readyProviders.find((candidate) => candidate.instanceId === id);
        return provider === undefined
          ? undefined
          : ({
              driverKind: provider.driver,
              enabled: provider.enabled,
              snapshot: { getSnapshot: Effect.succeed(provider) },
            } as never);
      }),
  }),
  Layer.succeed(RuntimePolicy.ExecutionPolicy, {
    resolve: ({ thread }) =>
      Effect.succeed({
        cwd: thread.worktreePath,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        workspaceResolution: { cwdSource: "worktreePath", multiRootDegraded: false },
      }),
  }),
).pipe(Layer.provideMerge(layerReaderDatabase));

const mainRuntimeTestLayer = MainRuntime.layer.pipe(
  Layer.provide(
    Layer.merge(
      layerNoScratchProjects,
      Layer.mock(BindingExecution)({
        readControlState: () => Effect.fail({ _tag: "BindingMissing" as const }),
      }),
    ),
  ),
);
const forkTestLayer = Layer.merge(ForkServiceModule.layer, mainRuntimeTestLayer).pipe(
  Layer.provide(Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(readyProviders) })),
  Layer.provideMerge(forkServicesLayer),
);

it.effect(
  "admits identical structured Main and Fork input and rejects it after grant revocation",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const main = yield* MainRuntime.ExodusRuntimeAdapter;
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped();
      yield* seedMainOrigin({ projectId: projectA, cwd });
      const created = yield* forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: projectA,
        title: "Selection context",
      });
      if (created.result.kind !== "created") throw new Error("Expected created fork");
      const forkConversationId = created.result.fork.forkConversationId;
      const choice = {
        version: 1,
        kind: "selection",
        contextId: "selection-parser",
        label: "parser.ts",
        payload: {
          resource: { kind: "file", projectId: projectA, path: "src/parser.ts" },
          excerpt: "const parser = 42;",
          range: { startLine: 7, endLine: 7 },
        },
      };
      const mention = {
        version: 1,
        kind: "mention",
        contextId: "mention-lexer",
        label: "lexer.ts",
        path: "src/lexer.ts",
      };
      const attachment = {
        type: "file",
        id: "attachment-log",
        name: "run.log",
        mimeType: "text/plain",
        sizeBytes: 5,
      };
      const decodeContext = Schema.decodeUnknownEffect(OrchestrationMessageContext);
      for (const [index, { text, records, attachments, path }] of [
        { text: "Explain these lines", records: [choice], attachments: [], path: "src/parser.ts" },
        { text: choice.payload.excerpt, records: [choice], attachments: [], path: "src/parser.ts" },
        { text: "Review lexer.ts", records: [mention], attachments: [], path: "src/lexer.ts" },
        {
          text: "Compare the log",
          records: [choice],
          attachments: [attachment],
          path: "src/parser.ts",
        },
      ].entries()) {
        const composerContext = yield* decodeContext({ version: 1, records });
        const mainSend = yield* main.admitMainSend({
          command: MainSendCommand,
          requestId: RequestId.make(`compare-main-${index}`),
          expectedVersion: EntityVersion.make(1),
          payload: { botId, text, attachments, composerContext },
        });
        const forkSend = yield* forks.sendMessage({
          requestId: RequestId.make(`compare-fork-${index}`),
          forkConversationId,
          text,
          attachments,
          composerContext,
        });
        if (forkSend.result.kind !== "accepted") throw new Error("Expected accepted Fork send");
        const messageIds = [mainSend.result.messageId, forkSend.result.messageId];
        for (const messageId of messageIds) {
          const [outbox] = yield* sql<{ readonly payloadJson: string }>`
          SELECT payload_json AS payloadJson FROM exodus_effect_outbox
          WHERE effect_type = 'exodus.native.dispatch'
            AND json_extract(payload_json, '$.message.messageId') = ${messageId}
        `;
          const message = JSON.parse(outbox!.payloadJson).message;
          expect(message).toMatchObject({ text, attachments, context: composerContext });
          expect(
            projectComposerContextForProvider({
              text: message.text,
              records: message.context.records,
            }),
          ).toContain(path);
        }
      }
      yield* revokeProject("revoke-comparison");
      const composerContext = yield* decodeContext({ version: 1, records: [choice] });
      const mainDenied = yield* Effect.flip(
        main.admitMainSend({
          command: MainSendCommand,
          requestId: RequestId.make("denied-main-selection"),
          expectedVersion: EntityVersion.make(1),
          payload: { botId, text: "Explain the selection", composerContext },
        }),
      );
      expect(mainDenied.commandError._tag).toBe("permission_denied");
      const denied = yield* forks.sendMessage({
        forkConversationId,
        text: "Explain the selection",
        composerContext,
      });
      expect(denied.result.kind).toBe("project_grant_required");
    }).pipe(Effect.provide(forkTestLayer)),
);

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
    INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
      ${mainCaller.threadId}, json_object(
        'id', ${mainCaller.threadId},
        'projectId', ${projectId ?? "scratch-default"},
        'title', 'Main',
        'runtimeMode', 'full-access',
        'interactionMode', 'default',
        'activeProviderThreadId', NULL,
        'createdAt', ${now},
        'updatedAt', ${now},
        'archivedAt', NULL,
        'deletedAt', NULL,
        'providerInstanceId', ${DEFAULT_MODEL.instanceId}
      )
    )
  `;
  const runId = RunId.make("run-origin-1");
  yield* sql`
    INSERT INTO exodus_runs (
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
      INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, ${projectId}, ${cwd}, '[]', ${now}, ${now})
    `;
  }
  return { runId, now };
});

it.effect("fails closed on every Fork command when ForkService is unavailable", () =>
  Effect.gen(function* () {
    const dispatch = yield* makeCommandDispatch();
    const requestId = RequestId.make("fork-without-service");
    for (const command of ForkUserCommands) {
      const error = yield* Effect.flip(
        dispatch({ command, requestId, payload: {} } as CommandEnvelope),
      );
      expect(error).toEqual({ _tag: "configuration_unavailable" });
    }
    const sql = yield* SqlClient.SqlClient;
    expect(
      yield* sql`SELECT request_id FROM exodus_command_receipts WHERE request_id IS NOT NULL`,
    ).toEqual([]);
  }).pipe(Effect.provide(forkServicesLayer)),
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
      const runRows = yield* sql`SELECT run_id FROM exodus_runs`;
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
      const outboxRows = yield* sql`SELECT effect_id FROM exodus_effect_outbox`;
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
      const missingProject = yield* Effect.flip(
        forks.createSummaryContinuation({
          originConversationId: mainCaller.conversationId,
          originBindingId: mainCaller.bindingId,
          targetProjectId: projectB,
        }),
      );
      expect(missingProject.reason).toBe("target_invalidated");
      expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectB}, 'Project B', '/repo/project-b', '[]', ${now}, ${now})
      `;

      const privateThreadId = ThreadId.make("thread-priv-1");
      const privateBindingId = BindingId.make("bind-priv-1");
      yield* sql`
        INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
          ${privateThreadId}, json_object(
            'id', ${privateThreadId},
            'projectId', 'scratch-default',
            'title', 'Main Personal',
            'runtimeMode', 'full-access',
            'interactionMode', 'default',
            'activeProviderThreadId', NULL,
            'createdAt', ${now},
            'updatedAt', ${now},
            'archivedAt', NULL,
            'deletedAt', NULL,
            'providerInstanceId', ${DEFAULT_MODEL.instanceId}
          )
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
        INSERT INTO exodus_messages (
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
      expect(yield* sql`SELECT effect_id FROM exodus_effect_outbox`).toEqual([]);
    }).pipe(Effect.provide(forkTestLayer)),
);

it.effect(
  "isolates Fork model overrides from Bot defaults and freezes Bot persona, scoped Skills, and tool ceiling on send",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped();
      const { now } = yield* seedMainOrigin({ projectId: projectA, cwd });

      yield* grantProject("grant-b", { projectId: projectB });
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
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

it.effect.each([
  { owner: "project", projectId: projectA },
  { owner: "bot_private", projectId: null },
])(
  "validates cited sources on bring-back conclusion and writes pure citations for $owner with zero Run wakes",
  ({ projectId }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { now } = yield* seedMainOrigin({ projectId });

      const created = yield* forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: projectId,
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
          ${citedId}, ${projectId ? "project" : "bot_private"}, ${projectId ?? botId}, 'thread_message', ${binding.threadId}, 'msg-fork-conclusion-1',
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

      const foreignReply = SourceId.make("src-main-reply");
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${foreignReply}, 'bot_private', ${botId}, 'thread_message', ${mainCaller.threadId},
          'msg-main-conclusion', 'bot', ${botId}, 1, ${digestText("Reply from Main.")}, 'committed', ${now}
        )
      `;
      const foreignCitation = yield* Effect.flip(
        forks.bringBackConclusion({
          forkConversationId: fork.forkConversationId,
          citedSource: { sourceId: foreignReply, revision: Revision.make(1) },
        }),
      );
      expect(foreignCitation.reason).toBe("permission_denied");
      expect(yield* sql`SELECT bring_back_id FROM exodus_fork_bring_backs`).toEqual([]);

      const runsBefore = yield* sql`SELECT run_id FROM exodus_runs`;
      const outboxBefore = yield* sql`SELECT effect_id FROM exodus_effect_outbox`;
      const timeline = yield* TimelineQuery.TimelineQuery;
      const origin = { conversationId: mainCaller.conversationId };
      const before = yield* timeline.readRuler(origin);

      const bringBack = forks.bringBackConclusion({
        requestId: RequestId.make("bring-back-lexer-citation"),
        forkConversationId: fork.forkConversationId,
        citedSource: { sourceId: citedId, revision: Revision.make(2) },
        note: "Confirmed lexer escape handling fix in fork.",
      });
      yield* sql`
        CREATE TRIGGER reject_citation_event BEFORE INSERT ON exodus_domain_events
        WHEN NEW.event_type = 'turn-item.updated'
        BEGIN SELECT RAISE(ABORT, 'fixture: citation event unavailable'); END
      `;
      const failedCommit = yield* Effect.flip(bringBack);
      expect(failedCommit.reason).toBe("internal_fault");
      expect(yield* sql`SELECT bring_back_id FROM exodus_fork_bring_backs`).toEqual([]);
      expect(
        yield* sql`
        SELECT request_id FROM exodus_command_receipts WHERE request_id = 'bring-back-lexer-citation'
      `,
      ).toEqual([]);
      expect(yield* timeline.readRuler(origin)).toEqual(before);
      yield* sql`DROP TRIGGER reject_citation_event`;

      const brought = yield* bringBack;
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

      const runsAfter = yield* sql`SELECT run_id FROM exodus_runs`;
      const outboxAfter = yield* sql`SELECT effect_id FROM exodus_effect_outbox`;
      expect(runsAfter).toEqual(runsBefore);
      expect(outboxAfter).toEqual(outboxBefore);

      const bringBacks = yield* sql<{ readonly bring_back_id: string }>`
        SELECT bring_back_id FROM exodus_fork_bring_backs
        WHERE fork_conversation_id = ${fork.forkConversationId}
      `;
      expect(bringBacks).toHaveLength(1);

      const passiveItems = yield* sql<{
        readonly type: string;
        readonly run_id: string | null;
        readonly turn_item_id: string;
      }>`
        SELECT type, run_id, turn_item_id FROM exodus_timeline_items
        WHERE thread_id = ${mainCaller.threadId}
      `;
      expect(passiveItems).toMatchObject([{ type: "system_notice", run_id: null }]);
      const citation = yield* timeline.windowAround({
        ...origin,
        bindingId: mainCaller.bindingId,
        turnItemId: TurnItemId.make(passiveItems[0]!.turn_item_id),
        beforeCount: 0,
        afterCount: 0,
      });
      expect(citation.items[0]?.item).toMatchObject({
        type: "system_notice",
        forkConclusion: true,
        forkBringBackId: brought.result.record.bringBackId,
        title: fork.title,
        message: "Confirmed lexer escape handling fix in fork.",
      });
      const eventTypes = yield* sql`
        SELECT event_type FROM exodus_domain_events
        WHERE aggregate_kind = 'thread' AND stream_id = ${mainCaller.threadId}
        ORDER BY sequence
      `;
      expect(eventTypes).toEqual([
        { event_type: "message.updated" },
        { event_type: "turn-item.updated" },
      ]);
      const after = yield* timeline.readRuler(origin);
      expect(after.snapshotVersion).toBeGreaterThan(before.snapshotVersion);
      expect(after.totalVisibleTurns).toBe(before.totalVisibleTurns + 1);
      expect(yield* bringBack).toEqual(brought);
      expect(yield* timeline.readRuler(origin)).toEqual(after);
      const principal = verifyHumanReadPrincipal({
        sessionId: "citation-reader",
        subject: "fixture-user",
        scopes: [AuthOrchestrationReadScope],
      })!;
      const request = { bringBackId: brought.result.record.bringBackId, cursor: null, limit: 5 };
      yield* sql`INSERT INTO exodus_messages (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
        VALUES ('msg-fork-conclusion-1', ${binding.threadId}, 'assistant', 0, ${now}, ${now}, ${JSON.stringify({ text: "Root cause in lexer escape handling." })})`;
      const firstPage = yield* readForkConclusionSource(principal, request);
      expect(firstPage).toMatchObject({
        kind: "page",
        source: { sourceId: citedId, revision: 2 },
        text: "Root ",
      });
      if (firstPage.kind !== "page") throw new Error("Expected source page");
      expect(firstPage.nextCursor).not.toBeNull();
      expect(
        yield* readForkConclusionSource(principal, { ...request, cursor: firstPage.nextCursor }),
      ).toMatchObject({ kind: "page", text: "cause" });
      expect(
        yield* readForkConclusionSource(
          {
            kind: "verified_human",
            sessionId: "forged",
            subject: "fixture-user",
            scopes: [AuthOrchestrationReadScope],
          } as never,
          request,
        ),
      ).toEqual({ kind: "unauthorized" });
      expect(
        yield* readForkConclusionSource(principal, { ...request, bringBackId: citedId }),
      ).toEqual({ kind: "not_found" });
      expect(
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE exodus_source_refs SET revision = 3 WHERE source_id = ${citedId}`;
              expect(yield* readForkConclusionSource(principal, request)).toEqual({
                kind: "revision_mismatch",
              });
              return yield* Effect.fail("rollback source_revision" as const);
            }),
          )
          .pipe(Effect.flip),
      ).toBe("rollback source_revision");
      expect(
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE exodus_messages SET payload_json = ${JSON.stringify({ text: "Changed original text" })} WHERE message_id = 'msg-fork-conclusion-1'`;
              expect(yield* readForkConclusionSource(principal, request)).toEqual({
                kind: "revision_mismatch",
              });
              return yield* Effect.fail("rollback changed_content" as const);
            }),
          )
          .pipe(Effect.flip),
      ).toBe("rollback changed_content");
      expect(
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE exodus_source_refs SET deleted_at = ${now} WHERE source_id = ${citedId}`;
              expect(yield* readForkConclusionSource(principal, request)).toEqual({
                kind: "deleted",
              });
              return yield* Effect.fail("rollback removed_source" as const);
            }),
          )
          .pipe(Effect.flip),
      ).toBe("rollback removed_source");
      yield* sql`UPDATE exodus_bots SET lifecycle = 'deleting', is_main = 0, deletion_barrier_at = ${now} WHERE bot_id = ${botId}`;
      const afterDeletion = yield* readForkConclusionSource(principal, {
        ...request,
        cursor: firstPage.nextCursor,
      });
      if (projectId === null) expect(afterDeletion).toEqual({ kind: "unauthorized" });
      else expect(afterDeletion).toMatchObject({ kind: "page", text: "cause" });
      expect(yield* sql`SELECT effect_id FROM exodus_effect_outbox`).toEqual(outboxAfter);
    }).pipe(
      Effect.provide(
        ForkServiceModule.layer.pipe(
          Layer.provide(
            Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(readyProviders) }),
          ),
          Layer.provideMerge(scratchFolders(false)),
          Layer.provideMerge(forkServicesLayer),
        ),
      ),
    ),
);

it.effect("rejects Fork send when the provider registry is empty", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const forks = yield* ForkServiceModule.ForkService;
    const fs = yield* FileSystem.FileSystem;
    yield* seedMainOrigin({ cwd: yield* fs.makeTempDirectoryScoped() });
    const created = yield* forks.createSummaryContinuation({
      originConversationId: mainCaller.conversationId,
      originBindingId: mainCaller.bindingId,
      targetProjectId: projectA,
    });
    if (created.result.kind !== "created") throw new Error("Expected created fork");
    const error = yield* Effect.flip(
      forks.sendMessage({
        forkConversationId: created.result.fork.forkConversationId,
        text: "This send requires a ready Pi model.",
      }),
    );
    expect(error.reason).toBe("configuration_unavailable");
    expect(yield* sql`SELECT effect_id FROM exodus_effect_outbox`).toEqual([]);
  }).pipe(
    Effect.provide(
      ForkServiceModule.layer.pipe(
        Layer.provide(Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([]) })),
        Layer.provideMerge(forkServicesLayer),
      ),
    ),
  ),
);

it.effect("requires managed scratch for a projectless Fork continuation", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const forks = yield* ForkServiceModule.ForkService;
    yield* seedMainOrigin();
    const error = yield* Effect.flip(
      forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: null,
      }),
    );
    expect(error.reason).toBe("configuration_unavailable");
    expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
  }).pipe(Effect.provide(forkTestLayer)),
);

const scratchFolders = (invalidateOrigin: boolean) =>
  Layer.effect(
    ManagedProjectFolders,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped().pipe(Effect.orDie);
      return ManagedProjectFolders.of({
        ensureScratchRoot: Effect.succeed(root),
        folderForThread: Effect.fn("ForkTest.folderForThread")(function* ({ threadId }) {
          expect(Option.isNone(yield* Effect.serviceOption(sql.transactionService))).toBe(true);
          const cwd = `${root}/${threadId}`;
          yield* fs.makeDirectory(cwd).pipe(Effect.orDie);
          // The origin changes between preparation and transactional admission.
          if (invalidateOrigin)
            yield* sql`
          UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'fixture'
          WHERE binding_id = ${mainCaller.bindingId}
        `.pipe(Effect.orDie);
          return Option.some(cwd);
        }),
        namedProjectsRoot: root,
        scratchRoot: Effect.succeedSome(root),
        createNamedProject: () => Effect.die("Unexpected named project creation"),
      });
    }),
  );

it.effect("allocates scratch before admission and removes it when the origin changes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const folders = yield* ManagedProjectFolders;
    const forks = yield* ForkServiceModule.ForkService;
    const root = yield* Effect.fromOption(yield* folders.scratchRoot);
    yield* seedMainOrigin();
    const error = yield* Effect.flip(
      forks.createSummaryContinuation({
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        targetProjectId: null,
      }),
    );
    expect(error.reason).toBe("target_invalidated");
    expect(yield* fs.readDirectory(root)).toEqual([]);
    expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
  }).pipe(
    Effect.provide(
      ForkServiceModule.layer.pipe(
        Layer.provide(
          Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(readyProviders) }),
        ),
        Layer.provideMerge(scratchFolders(true)),
        Layer.provideMerge(forkServicesLayer),
      ),
    ),
  ),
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
      expect(yield* sql`SELECT effect_id FROM exodus_effect_outbox`).toEqual([]);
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

const rootDispatchTestLayer = Layer.mergeAll(
  layerCommandHandlers.pipe(Layer.provide(personaLayer)),
  forkTestLayer,
  NodeServices.layer,
).pipe(Layer.provideMerge(forkServicesLayer));

it.effect(
  "routes Fork commands through root CommandDispatch and delivers verified project_file explicit sources and cross-conversation compactions only while authorized",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const authorization = yield* SourceAuthorization.SourceAuthorization;
      const dispatch = yield* makeCommandDispatch();
      const { now } = yield* seedMainOrigin({ projectId: null, cwd: "/scratch/personal-main" });

      const projDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-fork-project-file-" });
      const specFile = path.join(projDir, "architecture-notes.md");
      const specBody = "Verified Project B file content for continuation.";
      yield* fs.writeFileString(specFile, specBody);
      yield* grantProject("grant-b-dispatch", { projectId: projectB });
      yield* sql`
      INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectB}, 'Project B', ${projDir}, '[]', ${now}, ${now})
    `;

      const personalSourceId = SourceId.make("src-personal-msg-1");
      const personalMsgId = MessageId.make("msg-personal-1");
      yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at
      ) VALUES (
        ${personalSourceId}, 'bot_private', ${botId}, 'thread_message', ${mainCaller.threadId}, ${personalMsgId},
        'user', NULL, 1, ${digestText("Safe private origin fact")}, 'committed', ${now}
      )
    `;
      yield* sql`
      INSERT INTO exodus_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (
        ${personalMsgId}, ${mainCaller.threadId}, NULL, NULL, 'user', 0, ${now}, ${now},
        ${JSON.stringify({ id: personalMsgId, threadId: mainCaller.threadId, role: "user", text: "Safe private origin fact", createdBy: "user" })}
      )
    `;

      const projectFileSourceId = SourceId.make("src-project-b-file-1");
      yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, author_bot_id, revision, digest, publication_status, created_at
      ) VALUES (
        ${projectFileSourceId}, 'project', ${projectB}, 'project_file', ${projectB}, 'architecture-notes.md',
        'user', NULL, 1, ${digestText(specBody)}, 'committed', ${now}
      )
    `;

      const compactionId = CompactionId.make("comp-personal-origin-1");
      yield* insertCompactionRecordInTx(sql, {
        compactionId,
        conversationId: mainCaller.conversationId,
        bindingId: mainCaller.bindingId,
        threadId: mainCaller.threadId,
        settledRunId: RunId.make("run-origin-1"),
        providerThreadId: "pi-thread-1" as never,
        sessionFile: null,
        piEntryId: "entry-personal-ok",
        firstKeptEntryId: null,
        summaryText: "Safe personal origin summary.",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [{ sourceId: personalSourceId, revision: Revision.make(1) }],
        beforeTokenCount: 1500,
        afterTokenCount: 150,
        createdAt: now,
      });

      const createReceipt = yield* dispatch({
        requestId: RequestId.make("req-dispatch-cont-1"),
        command: ForkCreateSummaryContinuationCommand,
        payload: {
          originConversationId: mainCaller.conversationId,
          originBindingId: mainCaller.bindingId,
          targetProjectId: projectB,
          title: "Root dispatched continuation",
          confirmedCompactionId: compactionId,
          explicitSources: [{ sourceId: projectFileSourceId, revision: Revision.make(1) }],
        },
      } satisfies CommandEnvelope<typeof ForkCreateSummaryContinuationCommand>);
      expect(createReceipt.outcome.kind).toBe("success");
      if (createReceipt.outcome.kind !== "success") return;
      const createdValue = createReceipt.outcome.value as {
        readonly kind: string;
        readonly droppedMixedSummary: boolean;
        readonly fork: {
          readonly forkConversationId: ConversationId;
          readonly bindingId: BindingId;
          readonly threadId: ThreadId;
        };
      };
      expect(createdValue.kind).toBe("created");
      expect(createdValue.droppedMixedSummary).toBe(false);

      const updateReceipt = yield* dispatch({
        requestId: RequestId.make("req-dispatch-model-1"),
        command: ForkUpdateModelOverrideCommand,
        payload: {
          forkConversationId: createdValue.fork.forkConversationId,
          modelOverride: OVERRIDE_MODEL,
          expectedVersion: EntityVersion.make(1),
        },
      } satisfies CommandEnvelope<typeof ForkUpdateModelOverrideCommand>);
      expect(updateReceipt.outcome.kind).toBe("success");

      const sendReceipt = yield* dispatch({
        requestId: RequestId.make("req-dispatch-send-1"),
        command: ForkSendMessageCommand,
        payload: {
          forkConversationId: createdValue.fork.forkConversationId,
          text: "Continue using the file and summary.",
        },
      } satisfies CommandEnvelope<typeof ForkSendMessageCommand>);
      expect(sendReceipt.outcome.kind).toBe("success");

      const forkCaller = yield* authorization.readLiveCallerByThread(createdValue.fork.threadId);
      expect(forkCaller).toBeDefined();
      const delivery = yield* prepareSegmentHandoffDelivery(forkCaller!, RunId.make("fork-run-1"), {
        snapshotId: ExecutionSnapshotId.make("fork-snap-1"),
        createdAt: DateTime.formatIso(yield* DateTime.now),
      });
      expect(delivery.references.map((item) => item.category)).toEqual([
        "handoff_summary",
        "explicit_reference",
      ]);
      expect(delivery.references[0]?.text).toBe("Safe personal origin summary.");
      expect(delivery.references[1]?.text).toBe(specBody);

      // Non-fork caller with cross-conversation compaction must still be rejected as unverified_handoff_source.
      const otherBotId = BotId.make("bot-other-main");
      yield* insertBot(otherBotId);
      const otherMainConv = ConversationId.make("conv-other-main");
      const otherMainBinding = BindingId.make("bind-other-main");
      const otherMainThread = ThreadId.make("thread-other-main");
      yield* insertConversation(otherMainConv, "main", otherBotId, null);
      yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id,
        cwd, thread_id, status, version, created_at, updated_at
      ) VALUES (
        ${otherMainBinding}, ${otherMainConv}, ${otherBotId}, 'bot_main', 1, ${projectB},
        ${projDir}, ${otherMainThread}, 'valid', 1, ${now}, ${now}
      )
    `;
      const forgedCaller = yield* authorization.readLiveCallerByThread(otherMainThread);
      expect(forgedCaller).toBeDefined();
      yield* persistHandoffIntentInTx({
        conversationId: otherMainConv,
        sourceBindingId: mainCaller.bindingId,
        targetBindingId: otherMainBinding,
        reason: "restart_with_summary",
        selection: {
          compaction: {
            compactionId,
            conversationId: mainCaller.conversationId,
            bindingId: mainCaller.bindingId,
            threadId: mainCaller.threadId,
            settledRunId: RunId.make("run-origin-1"),
            providerThreadId: "pi-thread-1" as never,
            sessionFile: null,
            piEntryId: "entry-personal-ok",
            firstKeptEntryId: null,
            summaryText: "Safe personal origin summary.",
            coveredRunOrdinalFrom: 1,
            coveredRunOrdinalTo: 1,
            constituentSources: [{ sourceId: personalSourceId, revision: Revision.make(1) }],
            beforeTokenCount: 1500,
            afterTokenCount: 150,
            createdAt: now,
          },
          plan: {
            constituentSources: [
              {
                sourceId: personalSourceId,
                revision: Revision.make(1),
                digest: digestText("Safe private origin fact"),
              },
            ],
            references: [],
          },
          excluded: [],
          summaryDroppedReason: null,
        },
        now,
      });
      const forgedDelivery = yield* prepareSegmentHandoffDelivery(
        forgedCaller!,
        RunId.make("other-main-run-1"),
        {
          snapshotId: ExecutionSnapshotId.make("other-snap-1"),
          createdAt: "2026-11-26T00:00:01.000Z",
        },
      );
      expect(forgedDelivery.references).toEqual([]);
      expect(forgedDelivery.handoffs[0]?.summaryDroppedReason).toBe("unverified_handoff_source");
    }).pipe(Effect.provide(rootDispatchTestLayer)),
);

const rejectingNativeForkLayer = ForkServiceModule.layer.pipe(
  Layer.provide(Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(readyProviders) })),
  Layer.provide(
    Layer.unwrap(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return Layer.mock(BindingExecution)({
          forkAtRun: (command) =>
            Effect.gen(function* () {
              const now = "2026-11-26T00:00:05.000Z";
              yield* sql`
                INSERT OR REPLACE INTO exodus_command_receipts (
                  command_id, aggregate_kind, aggregate_id, command_type,
                  accepted_at, result_sequence, status, error
                ) VALUES (
                  ${command.commandId}, 'thread', ${command.targetThreadId}, 'thread.fork',
                  ${now}, 0, 'rejected', 'Strict native fork unavailable: missing native session'
                )
              `;
              return yield* Effect.fail({
                _tag: "BindingCommandFailed" as const,
                cause: "Strict native fork unavailable: missing native session",
              });
            }).pipe(Effect.catchTags({ SqlError: Effect.die })),
        });
      }),
    ),
  ),
  Layer.provideMerge(forkServicesLayer),
);

it.effect(
  "returns NativeForkUnavailableGuidance when native fork planning is rejected for a valid origin and keeps target_invalidated for invalid origins",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { runId } = yield* seedMainOrigin({ projectId: projectA });

      const unavailableRequestId = RequestId.make("req-native-unavailable-1");
      const first = yield* forks.createNative({
        requestId: unavailableRequestId,
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        originCutRunId: runId,
      });
      expect(first.result).toEqual({
        kind: "native_fork_unavailable",
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        originProjectId: projectA,
        suggestedCommand: ForkCreateSummaryContinuationCommand,
        message: "Strict native fork unavailable: missing native session",
      });
      expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);

      // Replay with the same RequestId returns the stored NativeForkUnavailableGuidance receipt.
      const replayed = yield* forks.createNative({
        requestId: unavailableRequestId,
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        originCutRunId: runId,
      });
      expect(replayed.receipt.receiptId).toBe(first.receipt.receiptId);
      expect(replayed.result).toEqual(first.result);

      // Crash-recovery replay (rejected native plan receipt persisted, Exodus receipt not yet written)
      // still returns NativeForkUnavailableGuidance while the origin remains valid.
      yield* sql`DELETE FROM exodus_command_receipts WHERE request_id = ${unavailableRequestId}`;
      const recovered = yield* forks.createNative({
        requestId: unavailableRequestId,
        originConversationId: mainCaller.conversationId,
        originBindingId: mainCaller.bindingId,
        originCutRunId: runId,
      });
      expect(recovered.result).toEqual(first.result);

      // Once the origin Bot is inactive/deleting, both replay and fresh requests return target_invalidated.
      yield* sql`
        UPDATE exodus_bots
        SET lifecycle = 'deleting', deletion_barrier_at = '2026-11-26T00:01:00.000Z'
        WHERE bot_id = ${botId}
      `;
      yield* sql`DELETE FROM exodus_command_receipts WHERE request_id = ${unavailableRequestId}`;
      const replayAfterInvalidation = yield* Effect.flip(
        forks.createNative({
          requestId: unavailableRequestId,
          originConversationId: mainCaller.conversationId,
          originBindingId: mainCaller.bindingId,
          originCutRunId: runId,
        }),
      );
      expect(replayAfterInvalidation.reason).toBe("target_invalidated");

      const freshAfterInvalidation = yield* Effect.flip(
        forks.createNative({
          requestId: RequestId.make("req-inactive-origin-1"),
          originConversationId: mainCaller.conversationId,
          originBindingId: mainCaller.bindingId,
          originCutRunId: runId,
        }),
      );
      expect(freshAfterInvalidation.reason).toBe("target_invalidated");
    }).pipe(Effect.provide(rejectingNativeForkLayer)),
);

const makeInvalidatingDuringDispatchLayer = (invalidate: "bot" | "binding") =>
  ForkServiceModule.layer.pipe(
    Layer.provide(Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(readyProviders) })),
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return Layer.mock(BindingExecution)({
            forkAtRun: (command) =>
              Effect.gen(function* () {
                const now = "2026-11-26T00:00:05.000Z";
                if (invalidate === "bot") {
                  yield* sql`
                    UPDATE exodus_bots
                    SET lifecycle = 'deleting', deletion_barrier_at = '2026-11-26T00:00:04.000Z'
                    WHERE bot_id = ${botId}
                  `;
                } else {
                  yield* sql`
                    UPDATE exodus_execution_bindings
                    SET status = 'invalidated', invalidation_reason = 'binding_replaced'
                    WHERE binding_id = ${mainCaller.bindingId}
                  `;
                }
                yield* sql`
                  INSERT OR REPLACE INTO exodus_command_receipts (
                    command_id, aggregate_kind, aggregate_id, command_type,
                    accepted_at, result_sequence, status, error
                  ) VALUES (
                    ${command.commandId}, 'thread', ${command.targetThreadId}, 'thread.fork',
                    ${now}, 0, 'rejected', 'Strict native fork unavailable: missing native session'
                  )
                `;
                return yield* Effect.fail({
                  _tag: "BindingCommandFailed" as const,
                  cause: "Strict native fork unavailable: missing native session",
                });
              }).pipe(Effect.catchTags({ SqlError: Effect.die })),
          });
        }),
      ),
    ),
    Layer.provideMerge(forkServicesLayer),
  );

it.effect(
  "commits target_invalidated instead of native_fork_unavailable when the origin Bot begins deletion during native fork dispatch",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { runId } = yield* seedMainOrigin({ projectId: projectA });

      const requestId = RequestId.make("req-race-bot-delete-1");
      const failed = yield* Effect.flip(
        forks.createNative({
          requestId,
          originConversationId: mainCaller.conversationId,
          originBindingId: mainCaller.bindingId,
          originCutRunId: runId,
        }),
      );
      expect(failed.reason).toBe("target_invalidated");

      const [receiptRow] = yield* sql<{ readonly outcome_json: string }>`
        SELECT outcome_json FROM exodus_command_receipts WHERE request_id = ${requestId}
      `;
      expect(receiptRow).toBeDefined();
      expect(JSON.parse(receiptRow!.outcome_json)).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
    }).pipe(Effect.provide(makeInvalidatingDuringDispatchLayer("bot"))),
);

it.effect(
  "commits target_invalidated instead of native_fork_unavailable when the origin binding is invalidated during native fork dispatch",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forks = yield* ForkServiceModule.ForkService;
      const { runId } = yield* seedMainOrigin({ projectId: projectA });

      const requestId = RequestId.make("req-race-binding-invalid-1");
      const failed = yield* Effect.flip(
        forks.createNative({
          requestId,
          originConversationId: mainCaller.conversationId,
          originBindingId: mainCaller.bindingId,
          originCutRunId: runId,
        }),
      );
      expect(failed.reason).toBe("target_invalidated");

      const [receiptRow] = yield* sql<{ readonly outcome_json: string }>`
        SELECT outcome_json FROM exodus_command_receipts WHERE request_id = ${requestId}
      `;
      expect(receiptRow).toBeDefined();
      expect(JSON.parse(receiptRow!.outcome_json)).toEqual({
        kind: "error",
        error: { _tag: "target_invalidated" },
      });
      expect(yield* sql`SELECT fork_conversation_id FROM exodus_forks`).toEqual([]);
    }).pipe(Effect.provide(makeInvalidatingDuringDispatchLayer("binding"))),
);
