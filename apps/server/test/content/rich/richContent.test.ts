import { layerRichContentSources } from "../../../src/composition/runtime/runtimePorts.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Check the exact synchronous SHA-256 digest against known JSON bytes.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, ExecutionCallerContext } from "@exodus/contracts/access";
import {
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  RICH_UI_MINIMAL_FORM,
  RICH_UI_MINIMAL_OPTION_COMPARE,
  RICH_UI_MINIMAL_TABLE,
} from "@exodus/contracts/content";
import { SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  createAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../../../src/content/attachment/attachmentStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import {
  botId,
  grantProject,
  insertBot,
  insertConversation,
  layerNoScratchProjects,
  layerSourceAuthorizationWithFolders,
  layerWithManagedFolders,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedOtherBot,
  seedRoomMember,
} from "../../access/session/Authorization.testkit.ts";
import * as HumanPrincipal from "../../../src/access/session/HumanPrincipal.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { noPersonaVersions } from "../../../src/execution/context/stableContext.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { formatRichViewWriteFailure } from "../../../src/content/rich/richContentValidation.ts";
import {
  ExodusUiToolName,
  RichContentService,
} from "../../../src/content/rich/richContentService.ts";

const timestamp = "2026-11-26T00:00:00.000Z";

const decodeSourceRevisionRef = Schema.decodeUnknownSync(SourceRevisionRef);
const decodeCaller = Schema.decodeUnknownSync(ExecutionCallerContext);

const scratchProjectId = ProjectId.make("project:scratch");
const modelSelection = {
  instanceId: ProviderInstanceId.make("pi"),
  model: "local/fixture",
  effort: "high",
} as const;
const dbServiceLayer = RichContentService.layer.pipe(
  Layer.provide(layerRichContentSources),
  Layer.provideMerge(
    layerWithManagedFolders(
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: "/fixture",
        isScratchProject: (id) => Effect.succeed(id === scratchProjectId),
      }),
    ),
  ),
);

const seedRichExecution = Effect.fn("RichContentTest.seedExecution")(function* (
  caller: ExecutionCallerContext = mainCaller,
) {
  const runId = RunId.make(`run:${caller.threadId}`);
  yield* seedExecutionRun({
    caller,
    runId,
    ordinal: 1,
    cwd: "/fixture",
    modelSelection,
    allowedToolIds: [ExodusUiToolName],
  }).pipe(
    Effect.provide(
      Layer.mock(PersonaDocuments)({
        resolveVersionRefs: () => Effect.succeed(noPersonaVersions),
      }),
    ),
  );
  if (caller.projectId === null) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET project_id = ${scratchProjectId} WHERE thread_id = ${caller.threadId}`;
  }
  return {
    threadId: caller.threadId,
    providerInstanceId: modelSelection.instanceId,
    execution: { runId, bindingId: caller.bindingId, bindingGeneration: caller.generation },
  };
});

const sampleTable = {
  kind: "table" as const,
  componentId: RichComponentId.make("tbl-main"),
  columns: [
    { key: "item", label: "Item", valueType: "text" as const, sortable: true },
    { key: "score", label: "Score", valueType: "number" as const, sortable: true },
  ],
  rows: [{ rowId: "row-1", cells: { item: "alpha", score: 10 } }],
};

const sampleChecklist = {
  kind: "choice_checklist" as const,
  componentId: RichComponentId.make("choice-main"),
  selectionMode: "single" as const,
  minSelections: 1,
  maxSelections: 1,
  allowContinue: true,
  options: [
    { optionId: "opt-a", label: "Use WAL", selected: true },
    { optionId: "opt-b", label: "Keep Rollback" },
  ],
};

const sampleForm = {
  kind: "form" as const,
  componentId: RichComponentId.make("form-main"),
  fields: [
    {
      name: "branchName",
      label: "Branch",
      fieldKind: "text" as const,
      required: true,
      minLength: 2,
    },
    { name: "workers", label: "Workers", fieldKind: "number" as const, min: 1, max: 8 },
    { name: "strict", label: "Strict", fieldKind: "toggle" as const },
    {
      name: "profile",
      label: "Profile",
      fieldKind: "select" as const,
      options: [
        { value: "fast", label: "Fast" },
        { value: "safe", label: "Safe" },
      ],
    },
    { name: "confidence", label: "Confidence", fieldKind: "range" as const, min: 0, max: 100 },
  ],
};

const seedBaseActorSql = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* insertBot(botId);
  yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${projectA},
      '/repo/project-a', ${mainCaller.threadId}, 'valid', 1, ${timestamp}, ${timestamp}
    )
  `;
});

const seedMainActor = Effect.gen(function* () {
  yield* seedBaseActorSql;
  yield* grantProject("grant-a", { projectId: projectA });
});

it.effect(
  "persists degraded and valid components in original order and replays identically after service restart with zero LLM dependencies",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-rich-restart-" });
      const dbPath = path.join(tempDir, "rich-content.sqlite");
      const sqliteFileLayer = NodeSqliteClient.layer({ filename: dbPath });
      const instanceOneLayer = RichContentService.layer.pipe(
        Layer.provide(layerRichContentSources),
        Layer.provide(layerSourceAuthorizationWithFolders(layerNoScratchProjects)),
        Layer.provideMerge(sqliteFileLayer),
      );

      const viewId = RichViewId.make("view-restart-1");
      yield* Effect.gen(function* () {
        yield* seedBaseActorSql;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO exodus_bot_project_grants (
            bot_id, project_id, status, revision, created_at, updated_at
          ) VALUES (${botId}, ${projectA}, 'active', 1, ${timestamp}, ${timestamp})
        `;
        const service = yield* RichContentService;
        const created = yield* service.createView({
          viewId,
          credential: yield* seedRichExecution(),
          title: "Release Decision",
          components: [
            sampleTable,
            {
              kind: "jsx_widget",
              componentId: "bad-jsx",
              html: "<script>alert(1)</script>",
            },
            sampleChecklist,
            sampleForm,
          ],
        });
        expect(created.degradedComponentIds).toEqual([RichComponentId.make("bad-jsx")]);
        expect(created.view.components.map((c) => c.kind)).toEqual([
          "table",
          "degraded",
          "choice_checklist",
          "form",
        ]);
      }).pipe(Effect.provide(instanceOneLayer));

      // Fresh SQLite + fresh RichContentService instance simulates restart (no LLM layer provided).
      const sqliteReloadLayer = NodeSqliteClient.layer({ filename: dbPath });
      const instanceTwoLayer = RichContentService.layer.pipe(
        Layer.provide(layerRichContentSources),
        Layer.provide(layerSourceAuthorizationWithFolders(layerNoScratchProjects)),
        Layer.provideMerge(sqliteReloadLayer),
      );
      yield* Effect.gen(function* () {
        const service = yield* RichContentService;
        const replayed = yield* service.replayView({ viewId });
        expect(replayed.kind).toBe("ready");
        if (replayed.kind === "ready") {
          expect(replayed.view.sourceVersion).toBe(1);
          expect(replayed.view.components.map((c) => c.kind)).toEqual([
            "table",
            "degraded",
            "choice_checklist",
            "form",
          ]);
          expect(replayed.view.components[1]).toEqual({
            kind: "degraded",
            componentId: RichComponentId.make("bad-jsx"),
            originalKind: "jsx_widget",
            reason: "unsupported_kind",
          });
        }
        const listed = yield* service.listConversationViews(mainCaller.conversationId);
        expect(listed).toHaveLength(1);
        expect(listed[0]?.viewId).toBe(viewId);

        const revised = yield* service.reviseView({
          viewId,
          title: "Release Decision v2",
          components: [sampleTable, sampleChecklist],
        });
        expect(revised?.sourceVersion).toBe(2);
      }).pipe(Effect.provide(instanceTwoLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "invalidates only affected excerpt and artifact_preview components on grant revocation, source deletion, and revision drift",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      yield* grantProject("grant-b", { projectId: projectB });
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL
        WHERE binding_id = ${mainCaller.bindingId}`;

      const excerptRef = decodeSourceRevisionRef({ sourceId: "src-excerpt", revision: 1 });
      const previewRef = decodeSourceRevisionRef({ sourceId: "src-preview", revision: 2 });

      const canonicalMetadata = {
        resourceKind: "document",
        mimeType: "text/plain",
        byteSize: 58,
        location: { kind: "project_relative", projectId: projectB, relativePath: "report.md" },
      };
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at, metadata_json
        ) VALUES
          ('src-excerpt', 'project', ${projectB}, 'project_file', ${projectB}, 'notes.md',
           'user', NULL, 1, 'digest-ex-1', 'committed', ${timestamp}, NULL, NULL),
          ('src-preview', 'project', ${projectB}, 'project_file', ${projectB}, 'report.md',
           'bot', ${botId}, 2, 'digest-pr-2', 'committed', ${timestamp}, NULL, ${JSON.stringify(canonicalMetadata)})
      `;

      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-sources-1");
      const created = yield* service.createView({
        viewId,
        credential: yield* seedRichExecution({ ...mainCaller, projectId: null }),
        components: [
          sampleTable,
          {
            kind: "excerpt",
            componentId: RichComponentId.make("comp-excerpt"),
            sourceRef: excerptRef,
            author: { kind: "user" },
            snippet: "Verified design decision in notes.md",
          },
          {
            kind: "artifact_preview",
            componentId: RichComponentId.make("comp-preview"),
            title: "Verification Report",
            sourceRef: previewRef,
            previewMode: "file",
          },
          sampleChecklist,
        ],
      });

      expect(created.view.components[2]).toMatchObject({ metadata: canonicalMetadata });
      // Older artifacts may have no metadata in their stored card.
      yield* sql`UPDATE exodus_ui_views
        SET components_json = json_remove(components_json, '$[2].metadata')
        WHERE view_id = ${viewId}`;
      const initialReplay = yield* service.replayView({ viewId });
      expect(initialReplay.kind).toBe("ready");
      if (initialReplay.kind === "ready") {
        expect(initialReplay.view.components[2]).toMatchObject({ metadata: canonicalMetadata });
        expect(initialReplay.view.components.map((c) => c.kind)).toEqual([
          "table",
          "excerpt",
          "artifact_preview",
          "choice_checklist",
        ]);
      }

      // Revoking projectB invalidates excerpt & artifact_preview only, leaving siblings healthy.
      yield* revokeProject("revoke-b", { projectId: projectB });
      const revokedReplay = yield* service.replayView({
        viewId,
        excerptComponentId: RichComponentId.make("comp-excerpt"),
      });
      expect(revokedReplay.kind).toBe("ready");
      if (revokedReplay.kind === "ready") {
        expect("excerptTarget" in revokedReplay).toBe(false);
        expect(revokedReplay.view.components.map((c) => c.kind)).toEqual([
          "table",
          "invalidated",
          "invalidated",
          "choice_checklist",
        ]);
        expect(revokedReplay.view.components[1]).toMatchObject({
          kind: "invalidated",
          originalKind: "excerpt",
          reason: "project_grant_revoked",
        });
        expect(revokedReplay.view.components[2]).toMatchObject({
          kind: "invalidated",
          originalKind: "artifact_preview",
          reason: "project_grant_revoked",
        });
      }

      // Restore grant and re-establish a valid binding, tombstone src-excerpt, and bump src-preview revision.
      yield* grantProject("regrant-b", { projectId: projectB });
      yield* sql`
        UPDATE exodus_execution_bindings
        SET status = 'valid', invalidation_reason = NULL
        WHERE binding_id = ${mainCaller.bindingId}
      `;
      yield* sql`
        UPDATE exodus_source_refs SET deleted_at = ${timestamp} WHERE source_id = 'src-excerpt'
      `;
      yield* sql`
        UPDATE exodus_source_refs SET revision = 3 WHERE source_id = 'src-preview'
      `;
      const mutatedReplay = yield* service.replayView({
        viewId,
        excerptComponentId: RichComponentId.make("comp-excerpt"),
      });
      expect(mutatedReplay.kind).toBe("ready");
      if (mutatedReplay.kind === "ready") {
        expect("excerptTarget" in mutatedReplay).toBe(false);
        expect(mutatedReplay.view.components[0]).toEqual(sampleTable);
        expect(mutatedReplay.view.components[1]).toMatchObject({
          kind: "invalidated",
          reason: "deleted",
        });
        expect(mutatedReplay.view.components[2]).toMatchObject({
          kind: "invalidated",
          reason: "revision_mismatch",
        });
        expect(mutatedReplay.view.components[3]).toEqual(sampleChecklist);
      }

      // listConversationViews applies the exact same live authorization & source invalidation.
      const listedViews = yield* service.listConversationViews(mainCaller.conversationId);
      expect(listedViews).toHaveLength(1);
      expect(listedViews[0]?.components.map((c) => c.kind)).toEqual([
        "table",
        "invalidated",
        "invalidated",
        "choice_checklist",
      ]);
      expect(JSON.stringify(listedViews[0])).not.toContain("Verified design decision");
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "enforces idempotency, payload conflicts, version conflicts, continuations, and live authorization on submitAction",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      yield* grantProject("grant-b", { projectId: projectB });
      yield* sql`UPDATE exodus_execution_bindings SET project_id = ${projectB}
        WHERE binding_id = ${mainCaller.bindingId}`;

      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-actions-1");
      yield* service.createView({
        viewId,
        credential: yield* seedRichExecution({ ...mainCaller, projectId: projectB }),
        components: [sampleChecklist, sampleForm],
      });

      const choiceActionId = RichActionId.make("act-choice-1");
      const firstReceipt = yield* service.submitAction({
        envelope: {
          channel: "server",
          actionId: choiceActionId,
          viewId,
          sourceVersion: EntityVersion.make(1),
          componentId: RichComponentId.make("choice-main"),
          actionKind: "choice_submit",
          payload: { selectedOptionIds: ["opt-a"] },
        },
      });
      expect(firstReceipt.status).toBe("committed");
      expect(firstReceipt.continuation).toBeNull();
      expect(firstReceipt.submittedSelection).toEqual(["opt-a"]);
      const replayNew = yield* service.listViews({ conversationId: mainCaller.conversationId });
      expect(
        replayNew.actionReceipts.find((receipt) => receipt.actionId === choiceActionId),
      ).toMatchObject({ submittedSelection: ["opt-a"], continuation: null });

      // Old rows had the choice in payload_json only; replay must not use defaults.
      yield* sql`
        UPDATE exodus_ui_action_receipts
        SET result_json = json_remove(result_json, '$.submittedSelection')
        WHERE action_id = ${choiceActionId}
      `;
      const replayLegacy = yield* service.listViews({ conversationId: mainCaller.conversationId });
      expect(
        replayLegacy.actionReceipts.find((receipt) => receipt.actionId === choiceActionId),
      ).toMatchObject({ submittedSelection: ["opt-a"], continuation: null });

      // Exact retry with same actionId + same payload returns original receipt without duplicating row.
      const retryReceipt = yield* service.submitAction({
        envelope: {
          channel: "server",
          actionId: choiceActionId,
          viewId,
          sourceVersion: EntityVersion.make(1),
          componentId: RichComponentId.make("choice-main"),
          actionKind: "choice_submit",
          payload: { selectedOptionIds: ["opt-a"] },
        },
      });
      expect(retryReceipt).toEqual(firstReceipt);

      const receiptRows = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM exodus_ui_action_receipts WHERE action_id = ${choiceActionId}
      `;
      expect(receiptRows[0]?.count).toBe(1);

      // Same actionId + different payload rejects cleanly.
      const payloadConflict = yield* Effect.flip(
        service.submitAction({
          envelope: {
            channel: "server",
            actionId: choiceActionId,
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("choice-main"),
            actionKind: "choice_submit",
            payload: { selectedOptionIds: ["opt-b"] },
          },
        }),
      );
      expect(payloadConflict._tag).toBe("action_payload_conflict");

      // continue_with_selection produces user turn continuation.
      const continueReceipt = yield* service.submitAction({
        envelope: {
          channel: "server",
          actionId: RichActionId.make("act-continue-1"),
          viewId,
          sourceVersion: EntityVersion.make(1),
          componentId: RichComponentId.make("choice-main"),
          actionKind: "continue_with_selection",
          payload: { selectedOptionIds: ["opt-a"], note: "ship phase 1" },
        },
      });
      expect(continueReceipt.continuation).toEqual({
        kind: "user_turn_input",
        viewId,
        componentId: RichComponentId.make("choice-main"),
        selectedOptionIds: ["opt-a"],
        selectedLabels: ["Use WAL"],
        summaryText: "Use WAL (ship phase 1)",
      });

      // Invalid form values reject; valid form values commit.
      const invalidForm = yield* Effect.flip(
        service.submitAction({
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-form-bad"),
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("form-main"),
            actionKind: "form_submit",
            payload: { values: { workers: 4 } },
          },
        }),
      );
      expect(invalidForm).toMatchObject({ _tag: "invalid_action", reason: "invalid_form_values" });

      const validForm = yield* service.submitAction({
        envelope: {
          channel: "server",
          actionId: RichActionId.make("act-form-ok"),
          viewId,
          sourceVersion: EntityVersion.make(1),
          componentId: RichComponentId.make("form-main"),
          actionKind: "form_submit",
          payload: {
            values: {
              branchName: "feat/rich-ui",
              workers: 4,
              strict: true,
              profile: "safe",
              confidence: 95,
            },
          },
        },
      });
      expect(validForm.status).toBe("committed");
      expect(validForm.submittedValues).toEqual({
        branchName: "feat/rich-ui",
        workers: 4,
        strict: true,
        profile: "safe",
        confidence: 95,
      });
      const reopened = yield* service.listViews({
        conversationId: mainCaller.conversationId,
      });
      expect(
        reopened.actionReceipts.find((receipt) => receipt.actionId === validForm.actionId)
          ?.submittedValues,
      ).toEqual(validForm.submittedValues);

      // Revise view to sourceVersion 2 -> stale sourceVersion 1 triggers version_conflict.
      yield* service.reviseView({
        viewId,
        components: [sampleChecklist, sampleForm],
      });
      const versionConflict = yield* Effect.flip(
        service.submitAction({
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-stale-1"),
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("choice-main"),
            actionKind: "choice_submit",
            payload: { selectedOptionIds: ["opt-b"] },
          },
        }),
      );
      expect(versionConflict).toEqual({
        _tag: "version_conflict",
        viewId,
        expectedVersion: EntityVersion.make(2),
        actualVersion: EntityVersion.make(1),
      });

      // Revoking project grant denies submitAction.
      yield* revokeProject("revoke-b", { projectId: projectB });
      const grantDenied = yield* Effect.flip(
        service.submitAction({
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-revoked-1"),
            viewId,
            sourceVersion: EntityVersion.make(2),
            componentId: RichComponentId.make("choice-main"),
            actionKind: "choice_submit",
            payload: { selectedOptionIds: ["opt-b"] },
          },
        }),
      );
      expect(grantDenied).toEqual({
        _tag: "permission_denied",
        viewId,
        reason: "project_grant_revoked",
      });

      // Removing Room member denies action on Room view.
      yield* grantProject("regrant-b", { projectId: projectB });
      yield* sql`
        UPDATE exodus_execution_bindings
        SET status = 'valid', invalidation_reason = NULL
        WHERE binding_id = ${mainCaller.bindingId}
      `;
      const roomCoordinatorBotId = BotId.make("bot-room-coord");
      yield* insertBot(roomCoordinatorBotId);
      const roomConvId = ConversationId.make("conv-room-perm");
      const roomId = RoomId.make("room-perm");
      const roomBindId = BindingId.make("bind-room-perm");
      const roomThreadId = ThreadId.make("thread-room-perm");
      yield* insertConversation(roomConvId, "room", null, roomId);
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (${roomId}, ${roomConvId}, 'Perm Room', ${roomCoordinatorBotId}, NULL, 1, 1, ${timestamp}, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${roomBindId}, ${roomConvId}, ${botId}, 'room_member', 1, NULL,
          '/scratch', ${roomThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES
          (${roomId}, ${roomCoordinatorBotId}, 'active', 1, ${timestamp}, NULL, ${timestamp}),
          (${roomId}, ${botId}, 'active', 1, ${timestamp}, NULL, ${timestamp})
      `;
      const roomViewId = RichViewId.make("view-room-perm");
      const roomCaller = decodeCaller({
        bindingId: roomBindId,
        conversationId: roomConvId,
        botId,
        kind: "room_member",
        generation: 1,
        projectId: null,
        threadId: roomThreadId,
      });
      yield* service.createView({
        viewId: roomViewId,
        credential: yield* seedRichExecution(roomCaller),
        components: [sampleChecklist],
      });
      yield* sql`
        UPDATE exodus_room_members
        SET status = 'removed', removed_at = ${timestamp}
        WHERE room_id = ${roomId} AND bot_id = ${botId}
      `;
      const memberDenied = yield* Effect.flip(
        service.submitAction({
          caller: roomCaller,
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-room-removed"),
            viewId: roomViewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("choice-main"),
            actionKind: "choice_submit",
            payload: { selectedOptionIds: ["opt-a"] },
          },
        }),
      );
      expect(memberDenied).toEqual({
        _tag: "permission_denied",
        viewId: roomViewId,
        reason: "room_membership_denied",
      });

      // Archiving / deleting author Bot invalidates replay and rejects submitAction.
      yield* sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${botId}`;
      expect(yield* service.replayView({ viewId })).toEqual({
        kind: "invalidated",
        viewId,
        reason: "author_bot_inactive",
      });
      expect(
        yield* Effect.flip(
          service.submitAction({
            envelope: {
              channel: "server",
              actionId: RichActionId.make("act-archived"),
              viewId,
              sourceVersion: EntityVersion.make(2),
              componentId: RichComponentId.make("choice-main"),
              actionKind: "choice_submit",
              payload: { selectedOptionIds: ["opt-a"] },
            },
          }),
        ),
      ).toEqual({
        _tag: "view_invalidated",
        viewId,
        reason: "author_bot_inactive",
      });

      yield* sql`UPDATE exodus_bots SET lifecycle = 'deleted', deletion_barrier_at = ${timestamp} WHERE bot_id = ${botId}`;
      expect(yield* service.replayView({ viewId })).toEqual({
        kind: "invalidated",
        viewId,
        reason: "author_bot_deleted",
      });

      expect(yield* service.invalidateView(roomViewId)).toBe(true);
      expect(yield* service.replayView({ viewId: roomViewId })).toEqual({
        kind: "invalidated",
        viewId: roomViewId,
        reason: "view_invalidated",
      });
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "cleanupForBot removes private views, receipts, and html_render attachments while preserving Room views, messages, and other Bots",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;

      const botB = BotId.make("bot-other");
      yield* insertBot(botB);

      const forkConvId = ConversationId.make("conv-a-fork");
      const forkBindId = BindingId.make("bind-a-fork");
      const forkThreadId = ThreadId.make("thread-a-fork");
      yield* insertConversation(forkConvId, "fork", botId, null);
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${forkBindId}, ${forkConvId}, ${botId}, 'bot_fork', 1, NULL,
          '/scratch', ${forkThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;

      const otherConvId = ConversationId.make("conv-b-main");
      const otherBindId = BindingId.make("bind-b-main");
      const otherThreadId = ThreadId.make("thread-b-main");
      yield* insertConversation(otherConvId, "main", botB, null);
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${otherBindId}, ${otherConvId}, ${botB}, 'bot_main', 1, NULL,
          '/scratch', ${otherThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;

      const roomConvId = ConversationId.make("conv-room-keep");
      const roomId = RoomId.make("room-keep");
      const roomBindId = BindingId.make("bind-room-keep");
      const roomThreadId = ThreadId.make("thread-room-keep");
      yield* insertConversation(roomConvId, "room", null, roomId);
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (${roomId}, ${roomConvId}, 'Shared Room', ${botB}, NULL, 2, 1, ${timestamp}, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id,
          cwd, thread_id, status, version, created_at, updated_at
        ) VALUES (
          ${roomBindId}, ${roomConvId}, ${botId}, 'room_member', 1, NULL,
          '/scratch', ${roomThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES
          (${roomId}, ${botB}, 'active', 1, ${timestamp}, NULL, ${timestamp}),
          (${roomId}, ${botId}, 'active', 1, ${timestamp}, NULL, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES (
          'room-msg-src', 'room', ${roomId}, 'room_message', ${roomId}, 'msg-1',
          'bot', ${botId}, 1, 'room-msg-digest', 'committed', ${timestamp}, NULL
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_messages (
          message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
          publication_status, body_text, created_at, updated_at
        ) VALUES (
          'msg-1', ${roomId}, 1, 'bot', ${botId}, 'room-msg-src', 1,
          'committed', 'Posted chart to room', ${timestamp}, ${timestamp}
        )
      `;

      // Seed html_render turn items & real attachment files on disk for Bot A private, Room, and Bot B.
      const mainAttId = `${toSafeThreadAttachmentSegment(mainCaller.threadId)}-00000000-0000-4000-8000-000000000001`;
      const forkAttId = `${toSafeThreadAttachmentSegment(forkThreadId)}-00000000-0000-4000-8000-000000000002`;
      const roomAttId = `${toSafeThreadAttachmentSegment(roomThreadId)}-00000000-0000-4000-8000-000000000003`;
      const otherAttId = `${toSafeThreadAttachmentSegment(otherThreadId)}-00000000-0000-4000-8000-000000000004`;

      const mainAttFile = path.join(config.attachmentsDir, `${mainAttId}.html`);
      const forkAttFile = path.join(config.attachmentsDir, `${forkAttId}.html`);
      const roomAttFile = path.join(config.attachmentsDir, `${roomAttId}.html`);
      const otherAttFile = path.join(config.attachmentsDir, `${otherAttId}.html`);
      for (const file of [mainAttFile, forkAttFile, roomAttFile, otherAttFile]) {
        yield* fs.writeFileString(file, "<html><body>chart</body></html>");
      }

      const seedHtmlItem = (turnItemId: string, threadId: ThreadId, attachmentId: string) => sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          ${turnItemId},
          ${threadId},
          1,
          'tool_call',
          'completed',
          ${timestamp},
          ${JSON.stringify({
            toolName: "mcp__exodus__html_render",
            output: [
              {
                type: "text",
                text: JSON.stringify({ htmlRender: { attachmentId, title: "Chart", height: 240 } }),
              },
            ],
          })}
        )
      `;
      yield* seedHtmlItem("ti-main", mainCaller.threadId, mainAttId);
      yield* seedHtmlItem("ti-fork", forkThreadId, forkAttId);
      yield* seedHtmlItem("ti-room", roomThreadId, roomAttId);
      yield* seedHtmlItem("ti-other", otherThreadId, otherAttId);

      const service = yield* RichContentService;
      const mainViewId = RichViewId.make("view-a-main");
      const forkViewId = RichViewId.make("view-a-fork");
      const roomViewId = RichViewId.make("view-a-room");
      const otherViewId = RichViewId.make("view-b-main");

      yield* service.createView({
        viewId: mainViewId,
        credential: yield* seedRichExecution(),
        components: [sampleChecklist],
      });
      yield* service.createView({
        viewId: forkViewId,
        credential: yield* seedRichExecution({
          ...mainCaller,
          kind: "bot_fork",
          projectId: null,
          bindingId: forkBindId,
          conversationId: forkConvId,
          threadId: forkThreadId,
        }),
        components: [sampleChecklist],
      });
      yield* service.createView({
        viewId: roomViewId,
        credential: yield* seedRichExecution({
          ...roomCaller,
          projectId: null,
          bindingId: roomBindId,
          conversationId: roomConvId,
          threadId: roomThreadId,
        }),
        components: [sampleChecklist],
      });
      yield* service.createView({
        viewId: otherViewId,
        credential: yield* seedRichExecution({
          ...mainCaller,
          botId: botB,
          projectId: null,
          bindingId: otherBindId,
          conversationId: otherConvId,
          threadId: otherThreadId,
        }),
        components: [sampleChecklist],
      });

      yield* service.submitAction({
        envelope: {
          channel: "server",
          actionId: RichActionId.make("act-a-main"),
          viewId: mainViewId,
          sourceVersion: EntityVersion.make(1),
          componentId: RichComponentId.make("choice-main"),
          actionKind: "choice_submit",
          payload: { selectedOptionIds: ["opt-a"] },
        },
      });
      yield* service.submitAction({
        envelope: {
          channel: "server",
          actionId: RichActionId.make("act-a-room"),
          viewId: roomViewId,
          sourceVersion: EntityVersion.make(1),
          componentId: RichComponentId.make("choice-main"),
          actionKind: "choice_submit",
          payload: { selectedOptionIds: ["opt-a"] },
        },
      });

      const cleanup = yield* service.cleanupForBot(botId);
      expect(cleanup.deletedViewCount).toBe(2);
      expect(cleanup.deletedReceiptCount).toBe(1);
      expect(cleanup.cleanedThreadCount).toBe(2);
      expect([...cleanup.deletedAttachmentThreadIds].sort()).toEqual(
        [mainCaller.threadId, forkThreadId].sort(),
      );

      // Private Bot A views and HTML attachments are gone.
      expect((yield* service.replayView({ viewId: mainViewId })).kind).toBe("not_found");
      expect((yield* service.replayView({ viewId: forkViewId })).kind).toBe("not_found");
      expect(yield* fs.exists(mainAttFile)).toBe(false);
      expect(yield* fs.exists(forkAttFile)).toBe(false);

      // Shared Room views, messages, receipts, and Room HTML attachments are preserved.
      const roomViewRows = yield* sql<{ readonly viewId: string }>`
        SELECT view_id AS viewId FROM exodus_ui_views WHERE view_id = ${roomViewId}
      `;
      expect(roomViewRows).toHaveLength(1);
      const roomMsgRows = yield* sql<{ readonly messageId: string }>`
        SELECT message_id AS messageId FROM exodus_room_messages WHERE room_id = ${roomId}
      `;
      expect(roomMsgRows).toHaveLength(1);
      expect(yield* fs.exists(roomAttFile)).toBe(true);

      // Other Bot views and HTML attachments remain untouched.
      expect((yield* service.replayView({ viewId: otherViewId })).kind).toBe("ready");
      expect(yield* fs.exists(otherAttFile)).toBe(true);

      // cleanupForConversation deletes conversation-scoped Room view, receipt, and attachment cleanly.
      const convCleanup = yield* service.cleanupForConversation(roomConvId);
      expect(convCleanup.deletedViewCount).toBe(1);
      expect(convCleanup.deletedReceiptCount).toBe(1);
      expect(yield* fs.exists(roomAttFile)).toBe(false);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          dbServiceLayer,
          ServerConfig.layerTest(process.cwd(), { prefix: "exodus-rich-cleanup-" }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
);

it.effect(
  "verifies SourceRefs on createView/reviseView, enforces SafeRichUiText title validation, and cleans crash-orphaned private HTML files",
  () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      yield* seedOtherBot();
      yield* seedRoomMember();
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (${roomId}, ${roomCaller.conversationId}, 'Keep Room', ${otherBotId}, NULL, 1, 1, ${timestamp}, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES
          (${roomId}, ${otherBotId}, 'active', 1, ${timestamp}, NULL, ${timestamp}),
          (${roomId}, ${botId}, 'active', 1, ${timestamp}, NULL, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES
          ('src-ungranted-b', 'project', ${projectB}, 'project_file', ${projectB}, 'secret.md',
           'user', NULL, 1, 'digest-sec', 'committed', ${timestamp}, NULL),
          ('src-stale-a', 'project', ${projectA}, 'project_file', ${projectA}, 'notes.md',
           'user', NULL, 2, 'digest-notes', 'committed', ${timestamp}, NULL)
      `;

      const service = yield* RichContentService;
      const credential = yield* seedRichExecution();

      // Unsafe title fails before insert and leaves listConversationViews intact.
      const badTitleError = yield* Effect.flip(
        service.createView({
          viewId: RichViewId.make("view-bad-title"),
          credential,
          title: "<script>alert(1)</script>",
          components: [sampleTable],
        }),
      );
      expect(badTitleError).toEqual({ _tag: "invalid_view", reason: "invalid_title" });
      expect(
        yield* sql`SELECT view_id FROM exodus_ui_views WHERE view_id = 'view-bad-title'`,
      ).toEqual([]);

      // Unverified / missing / stale / unauthorized SourceRefs degrade immediately on createView & reviseView.
      const created = yield* service.createView({
        viewId: RichViewId.make("view-write-verify"),
        credential,
        title: "Verified Header",
        components: [
          sampleTable,
          {
            kind: "excerpt",
            componentId: RichComponentId.make("ex-missing"),
            sourceRef: decodeSourceRevisionRef({ sourceId: "src-does-not-exist", revision: 1 }),
            author: { kind: "user" },
            snippet: "Forged missing snippet",
          },
          {
            kind: "excerpt",
            componentId: RichComponentId.make("ex-stale"),
            sourceRef: decodeSourceRevisionRef({ sourceId: "src-stale-a", revision: 1 }),
            author: { kind: "user" },
            snippet: "Forged stale snippet",
          },
          {
            kind: "artifact_preview",
            componentId: RichComponentId.make("pr-denied"),
            title: "Secret preview",
            sourceRef: decodeSourceRevisionRef({ sourceId: "src-ungranted-b", revision: 1 }),
            previewMode: "file",
          },
        ],
      });
      expect(created.degradedComponentIds.map(String)).toEqual([
        "ex-missing",
        "ex-stale",
        "pr-denied",
      ]);
      expect(created.view.components.map((c) => c.kind)).toEqual([
        "table",
        "invalidated",
        "invalidated",
        "invalidated",
      ]);
      expect(created.view.components[1]).toMatchObject({
        kind: "invalidated",
        reason: "not_found",
      });
      expect(created.view.components[2]).toMatchObject({
        kind: "invalidated",
        reason: "revision_mismatch",
      });
      expect(created.view.components[3]).toMatchObject({
        kind: "invalidated",
        reason: "project_grant_revoked",
      });
      expect(JSON.stringify(created.view)).not.toContain("Forged missing snippet");
      expect(JSON.stringify(created.view)).not.toContain("Forged stale snippet");

      const listed = yield* service.listConversationViews(mainCaller.conversationId);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.title).toBe("Verified Header");

      const badReviseTitle = yield* Effect.flip(
        service.reviseView({
          viewId: RichViewId.make("view-write-verify"),
          title: "javascript:alert(1)",
          components: [sampleTable],
        }),
      );
      expect(badReviseTitle).toEqual({ _tag: "invalid_view", reason: "invalid_title" });

      // Crash-orphaned private html_render file (no turn projection row) is cleaned on cleanupForBot.
      const orphanAttId = createAttachmentId(mainCaller.threadId, "html")!;
      const roomAttId = createAttachmentId(roomCaller.threadId, "html")!;
      const otherAttId = createAttachmentId(otherCaller.threadId, "html")!;
      const orphanPath = path.join(config.attachmentsDir, `${orphanAttId}.html`);
      const roomPath = path.join(config.attachmentsDir, `${roomAttId}.html`);
      const otherPath = path.join(config.attachmentsDir, `${otherAttId}.html`);
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fs.writeFileString(orphanPath, "<!doctype html><p>orphan</p>");
      yield* fs.writeFileString(roomPath, "<!doctype html><p>room</p>");
      yield* fs.writeFileString(otherPath, "<!doctype html><p>other</p>");

      const cleanup = yield* service.cleanupForBot(botId);
      expect(cleanup.deletedAttachmentThreadIds).toContain(mainCaller.threadId);
      expect(yield* fs.exists(orphanPath)).toBe(false);
      expect(yield* fs.exists(roomPath)).toBe(true);
      expect(yield* fs.exists(otherPath)).toBe(true);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          dbServiceLayer,
          ServerConfig.layerTest(process.cwd(), { prefix: "exodus-rich-write-orphan-" }),
        ).pipe(Layer.provideMerge(NodeServices.layer)),
      ),
    ),
);

it.effect(
  "invalidates project-bound and Room tables on revocation, blocks cross-bot callers, enforces full operation digest, and allows non-shadowed checklists",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      yield* seedOtherBot();
      yield* seedRoomMember();
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
        ) VALUES (${roomId}, ${roomCaller.conversationId}, 'Secure Room', ${otherBotId}, NULL, 1, 1, ${timestamp}, ${timestamp})
      `;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL
        WHERE binding_id = ${roomCaller.bindingId}`;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES
          (${roomId}, ${otherBotId}, 'active', 1, ${timestamp}, NULL, ${timestamp}),
          (${roomId}, ${botId}, 'active', 1, ${timestamp}, NULL, ${timestamp})
      `;

      const service = yield* RichContentService;
      const credential = yield* seedRichExecution();

      // Malformed siblings cannot shadow valid choices on the private view.
      const privateViewId = RichViewId.make("view-private-strict");
      yield* service.createView({
        viewId: privateViewId,
        credential,
        components: [
          { kind: "jsx_widget", componentId: "choice-main", html: "<script>bad()</script>" },
          sampleChecklist,
          {
            ...sampleChecklist,
            componentId: RichComponentId.make("choice-second"),
          },
        ],
      });

      const crossBotErr = yield* Effect.flip(
        service.submitAction({
          caller: otherCaller,
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-cross-bot"),
            viewId: privateViewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("choice-main"),
            actionKind: "choice_submit",
            payload: { selectedOptionIds: ["opt-a"] },
          },
        }),
      );
      expect(crossBotErr).toMatchObject({
        _tag: "permission_denied",
        viewId: privateViewId,
        reason: "cross_conversation_denied",
      });

      // Valid checklist action succeeds despite preceding malformed component using the same raw componentId.
      const actId = RichActionId.make("act-op-identity");
      const baseEnvelope = {
        channel: "server" as const,
        actionId: actId,
        viewId: privateViewId,
        sourceVersion: EntityVersion.make(1),
        componentId: RichComponentId.make("choice-main"),
        actionKind: "choice_submit" as const,
        payload: { selectedOptionIds: ["opt-a"] },
      };
      const first = yield* service.submitAction({ caller: mainCaller, envelope: baseEnvelope });
      expect(first.status).toBe("committed");

      // Different componentId with identical actionId & payload -> action_payload_conflict.
      const diffComponent = yield* Effect.flip(
        service.submitAction({
          caller: mainCaller,
          envelope: {
            ...baseEnvelope,
            componentId: RichComponentId.make("choice-second"),
          },
        }),
      );
      expect(diffComponent._tag).toBe("action_payload_conflict");

      // Different sourceVersion with identical actionId & payload -> action_payload_conflict.
      yield* service.reviseView({
        viewId: privateViewId,
        components: [sampleChecklist],
      });
      const diffVersion = yield* Effect.flip(
        service.submitAction({
          caller: mainCaller,
          envelope: {
            ...baseEnvelope,
            sourceVersion: EntityVersion.make(2),
          },
        }),
      );
      expect(diffVersion._tag).toBe("action_payload_conflict");

      // Project-bound inline table invalidates in BOTH replayView and listConversationViews when grant is revoked (P1 #5).
      const projectTableViewId = RichViewId.make("view-project-table");
      yield* service.createView({
        viewId: projectTableViewId,
        credential,
        title: "Sensitive Project Plan",
        components: [sampleTable],
      });
      expect((yield* service.replayView({ viewId: projectTableViewId })).kind).toBe("ready");

      yield* revokeProject("revoke-a-table", { projectId: projectA });
      expect(yield* service.replayView({ viewId: projectTableViewId })).toMatchObject({
        kind: "invalidated",
        viewId: projectTableViewId,
      });
      const listedAfterRevoke = yield* service.listConversationViews(mainCaller.conversationId);
      const replayedProjectView = listedAfterRevoke.find((v) => v.viewId === projectTableViewId);
      expect(replayedProjectView?.status).toBe("invalidated");
      expect(replayedProjectView?.title).toBeNull();
      expect(replayedProjectView?.components).toEqual([]);

      // Room inline table invalidates in BOTH replayView and listConversationViews when Room member is removed (P1 #5).
      const roomTableViewId = RichViewId.make("view-room-table");
      yield* service.createView({
        viewId: roomTableViewId,
        credential: yield* seedRichExecution({ ...roomCaller, projectId: null }),
        components: [sampleTable],
      });
      expect((yield* service.replayView({ viewId: roomTableViewId })).kind).toBe("ready");
      yield* sql`
        UPDATE exodus_room_members
        SET status = 'removed', removed_at = ${timestamp}
        WHERE room_id = ${roomId} AND bot_id = ${botId}
      `;
      expect(yield* service.replayView({ viewId: roomTableViewId })).toMatchObject({
        kind: "invalidated",
        viewId: roomTableViewId,
        reason: "room_membership_denied",
      });
      const roomList = yield* service.listConversationViews(roomCaller.conversationId);
      expect(roomList[0]).toMatchObject({
        viewId: roomTableViewId,
        status: "invalidated",
        components: [],
      });
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "replays an existing form receipt with numeric field names and rejects changed values",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* RichContentService;
      yield* seedMainActor;
      const viewId = RichViewId.make("numeric-fields-view");
      const componentId = RichComponentId.make("numeric-fields-form");
      yield* service.createView({
        viewId,
        credential: yield* seedRichExecution(),
        components: [
          {
            kind: "form",
            componentId,
            fields: [
              { name: "2", label: "Two", fieldKind: "text" },
              { name: "10", label: "Ten", fieldKind: "text" },
            ],
          },
        ],
      });
      const actionId = RichActionId.make("numeric-fields-action");
      const envelope = {
        channel: "server",
        actionId,
        viewId,
        componentId,
        sourceVersion: EntityVersion.make(1),
        actionKind: "form_submit",
        payload: { values: { 2: "two", 10: "ten" } },
      };
      const receipt = yield* service.submitAction({ envelope });
      const oldDigest = NodeCrypto.createHash("sha256")
        .update(
          '{"componentId":"numeric-fields-form","kind":"form_submit","payload":{"values":{"2":"two","10":"ten"}},"sourceVersion":1,"viewId":"numeric-fields-view"}',
        )
        .digest("hex");
      yield* sql`UPDATE exodus_ui_action_receipts SET payload_digest = ${oldDigest}
        WHERE action_id = ${actionId}`;
      expect(yield* service.submitAction({ envelope })).toEqual(receipt);
      expect(
        yield* service
          .submitAction({
            envelope: { ...envelope, payload: { values: { 2: "changed", 10: "ten" } } },
          })
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "action_payload_conflict" });
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "creates views on the writer and rejects creation after a concurrent binding revocation",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const service = yield* RichContentService;
      const authorization = yield* SourceAuthorization.SourceAuthorization;
      yield* seedMainActor;
      const credential = yield* seedRichExecution();
      const { queries, trace } = traceSqlRouting();
      const input = { credential, components: [sampleTable] };
      const created = yield* trace(service.createView(input));
      expect(created.view.author.originBindingId).toBe(mainCaller.bindingId);
      const runCheck = queries.find(({ query }) => query.includes("SELECT run.run_id"));
      const insert = queries.find(({ query }) => query.includes("INSERT INTO exodus_ui_views"));
      expect(runCheck?.connection).toBe("writer");
      expect(insert?.connection).toBe(runCheck?.connection);

      const changed = yield* Deferred.make<void>();
      const commit = yield* Deferred.make<void>();
      const writer = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated',
          invalidation_reason = 'grant_revoked' WHERE binding_id = ${mainCaller.bindingId}`;
            yield* Deferred.succeed(changed, undefined);
            yield* Deferred.await(commit);
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(changed);
      // A separate WAL reader still sees the live credential while revocation is uncommitted.
      expect(yield* authorization.readAuthorizedToolIds(credential)).toBeDefined();
      const viewId = RichViewId.make("view-during-revocation");
      const pending = yield* service
        .createView({ ...input, viewId })
        .pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(commit, undefined);
      yield* Fiber.join(writer);
      expect(yield* Fiber.join(pending)).toEqual({ _tag: "permission_denied" });
      expect(yield* sql`SELECT view_id FROM exodus_ui_views WHERE view_id = ${viewId}`).toEqual([]);
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "rejects submitAction atomically and writes 0 receipts when author is deleted prior to receipt commit",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-tx-recheck");
      yield* service.createView({
        viewId,
        credential: yield* seedRichExecution(),
        components: [sampleChecklist],
      });

      yield* sql`
        UPDATE exodus_bots
        SET lifecycle = 'deleted', deletion_barrier_at = ${timestamp}
        WHERE bot_id = ${botId}
      `;
      const actionId = RichActionId.make("act-tx-deleted");
      const err = yield* Effect.flip(
        service.submitAction({
          envelope: {
            channel: "server",
            actionId,
            viewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("choice-main"),
            actionKind: "choice_submit",
            payload: { selectedOptionIds: ["opt-a"] },
          },
        }),
      );
      expect(err).toEqual({
        _tag: "view_invalidated",
        viewId,
        reason: "author_bot_deleted",
      });
      const receipts = yield* sql<{ readonly actionId: string }>`
        SELECT action_id AS actionId FROM exodus_ui_action_receipts WHERE action_id = ${actionId}
      `;
      expect(receipts).toEqual([]);
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "requires VerifiedHumanPrincipal for projectless callerless user_private replay and blocks Room anti-laundering",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      yield* seedRoomMember();
      yield* grantProject("grant-room-rich");
      const privId = SourceId.make("src-rich-user-private");
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES (
          ${privId}, 'user_private', 'user', 'environment_event', 'sub:rich', 'evt:rich',
          'system', NULL, 1, 'digest-rich-priv', 'committed', ${timestamp}, NULL
        )
      `;
      const excerptComp = {
        kind: "excerpt" as const,
        componentId: RichComponentId.make("excerpt-priv"),
        sourceRef: { sourceId: privId, revision: 1 },
        author: { kind: "user" as const },
        snippet: "Private user observation excerpt",
      };

      const systemViewId = RichViewId.make("view-system-user-private");
      yield* sql`
        INSERT INTO exodus_ui_views (
          view_id, author_kind, author_bot_id, origin_binding_id, conversation_id, room_id,
          work_item_id, project_id, title, source_version, components_json, referenced_sources_json,
          status, created_at, updated_at
        ) VALUES (
          ${systemViewId}, 'system', NULL, NULL, ${mainCaller.conversationId}, NULL, NULL, NULL,
          'System Private View', 1, ${JSON.stringify([excerptComp])},
          ${JSON.stringify([{ sourceId: privId, revision: 1 }])}, 'active', ${timestamp}, ${timestamp}
        )
      `;

      const service = yield* RichContentService;
      // Callerless & principal-less replay must NOT bypass user_private authorization.
      const unauthReplay = yield* service.replayView({ viewId: systemViewId });
      expect(unauthReplay.kind).toBe("ready");
      if (unauthReplay.kind === "ready") {
        expect(unauthReplay.view.components[0]).toMatchObject({
          kind: "invalidated",
          reason: "unauthorized",
        });
      }

      // Authenticated human read principal accesses user_private component cleanly.
      const humanPrincipal = HumanPrincipal.verifyHumanReadPrincipal({
        sessionId: "sess-rich-human",
        subject: "human-owner",
        scopes: [AuthOrchestrationReadScope],
      });
      expect(humanPrincipal).toBeDefined();
      const humanReplay = yield* service.replayView({
        viewId: systemViewId,
        principal: humanPrincipal!,
      });
      expect(humanReplay.kind).toBe("ready");
      if (humanReplay.kind === "ready") {
        expect(humanReplay.view.components[0]).toMatchObject({ kind: "excerpt" });
      }

      // Room views cannot launder user_private references even for human or Room caller.
      yield* sql`
        INSERT INTO exodus_rooms (
          room_id, conversation_id, name, coordinator_bot_id, project_id,
          next_seq, revision, created_at, updated_at
        ) VALUES (
          ${roomId}, ${roomCaller.conversationId}, 'Room Launder', ${botId}, ${projectA},
          1, 1, ${timestamp}, ${timestamp}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_members (
          room_id, bot_id, status, revision, joined_at, removed_at, updated_at
        ) VALUES (${roomId}, ${botId}, 'active', 1, ${timestamp}, NULL, ${timestamp})
      `;
      const roomPrivViewId = RichViewId.make("view-room-user-private");
      yield* sql`
        INSERT INTO exodus_ui_views (
          view_id, author_kind, author_bot_id, origin_binding_id, conversation_id, room_id,
          work_item_id, project_id, title, source_version, components_json, referenced_sources_json,
          status, created_at, updated_at
        ) VALUES (
          ${roomPrivViewId}, 'bot', ${botId}, ${roomCaller.bindingId}, ${roomCaller.conversationId}, ${roomId},
          NULL, NULL, 'Room Launder Attempt', 1, ${JSON.stringify([excerptComp])},
          ${JSON.stringify([{ sourceId: privId, revision: 1 }])}, 'active', ${timestamp}, ${timestamp}
        )
      `;
      const roomReplay = yield* service.replayView({
        viewId: roomPrivViewId,
        caller: roomCaller,
      });
      expect(roomReplay.kind).toBe("ready");
      if (roomReplay.kind === "ready") {
        expect(roomReplay.view.components[0]).toMatchObject({
          kind: "invalidated",
          reason: "unauthorized",
        });
      }
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "rejects a fully invalid option_compare and table without persisting degraded placeholders",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-unrenderable");
      const components = [
        { kind: "option_compare", componentId: "oc1" },
        { kind: "table", componentId: "t1" },
      ];
      const error = yield* service
        .createView({
          viewId,
          credential: yield* seedRichExecution(),
          components,
        })
        .pipe(Effect.flip);
      expect(error._tag).toBe("invalid_view");
      if (error._tag !== "invalid_view") return;
      const message = formatRichViewWriteFailure(components, error.reason);
      expect(message).toContain("options");
      expect(message).toContain("columns");
      expect(message).not.toContain("invalid_schema");
      expect(message).not.toContain("no_renderable_component");
      expect(yield* sql`SELECT view_id FROM exodus_ui_views WHERE view_id = ${viewId}`).toEqual([]);
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect("creates a minimal option_compare and table that replay as renderable components", () =>
  Effect.gen(function* () {
    yield* seedMainActor;
    const service = yield* RichContentService;
    const viewId = RichViewId.make("view-minimal-contract");
    const created = yield* service.createView({
      viewId,
      credential: yield* seedRichExecution(),
      title: "Compare",
      components: [RICH_UI_MINIMAL_OPTION_COMPARE, RICH_UI_MINIMAL_TABLE],
    });
    expect(created.degradedComponentIds).toEqual([]);
    expect(created.view.components.map((component) => component.kind)).toEqual([
      "option_compare",
      "table",
    ]);
    const replayed = yield* service.replayView({ viewId, caller: mainCaller });
    expect(replayed.kind).toBe("ready");
    if (replayed.kind !== "ready") return;
    expect(replayed.view.components.map((component) => component.kind)).toEqual([
      "option_compare",
      "table",
    ]);
  }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "rejects a select without options and a range without bounds without persisting placeholders",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-invalid-form");
      const components = [
        {
          kind: "form",
          componentId: "f-select",
          fields: [{ name: "choice", label: "Choice", fieldKind: "select" }],
        },
        {
          kind: "form",
          componentId: "f-range",
          fields: [{ name: "amount", label: "Amount", fieldKind: "range" }],
        },
      ];
      const error = yield* service
        .createView({
          viewId,
          credential: yield* seedRichExecution(),
          components,
        })
        .pipe(Effect.flip);
      expect(error._tag).toBe("invalid_view");
      if (error._tag !== "invalid_view") return;
      const message = formatRichViewWriteFailure(components, error.reason);
      expect(message).toContain("options");
      expect(message).toContain("min");
      expect(message).toContain("max");
      expect(message).not.toContain("invalid_schema");
      expect(message).not.toContain("no_renderable_component");
      expect(yield* sql`SELECT view_id FROM exodus_ui_views WHERE view_id = ${viewId}`).toEqual([]);
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "creates a minimal form with select and range that replays as a renderable component",
  () =>
    Effect.gen(function* () {
      yield* seedMainActor;
      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-minimal-form");
      const created = yield* service.createView({
        viewId,
        credential: yield* seedRichExecution(),
        title: "Form",
        components: [RICH_UI_MINIMAL_FORM],
      });
      expect(created.degradedComponentIds).toEqual([]);
      expect(created.view.components.map((component) => component.kind)).toEqual(["form"]);
      const replayed = yield* service.replayView({ viewId, caller: mainCaller });
      expect(replayed.kind).toBe("ready");
      if (replayed.kind !== "ready") return;
      expect(replayed.view.components[0]).toMatchObject({
        kind: "form",
        fields: [
          { fieldKind: "select", options: [{ value: "a", label: "Alpha" }] },
          { fieldKind: "range", min: 0, max: 10 },
        ],
      });
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect("resolves a clicked excerpt from the committed source locator and rechecks it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainActor;
    yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        author_kind, revision, digest, publication_status, created_at
      ) VALUES (
        'opaque-source-qa', 'project', ${projectA}, 'thread_message', ${mainCaller.threadId}, 'original-message',
        'user', 1, 'fixture-digest', 'committed', ${timestamp}
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
      ) VALUES (
        'linked-turn-item', ${mainCaller.threadId}, 1, 'user_message', 'completed', ${timestamp},
        '{"messageId":"original-message"}'
      )
    `;
    const service = yield* RichContentService;
    const viewId = RichViewId.make("view-source-navigation");
    const excerptComponentId = RichComponentId.make("excerpt-navigation");
    yield* service.createView({
      viewId,
      credential: yield* seedRichExecution(),
      components: [
        {
          kind: "excerpt",
          componentId: excerptComponentId,
          sourceRef: decodeSourceRevisionRef({ sourceId: "opaque-source-qa", revision: 1 }),
          author: { kind: "user" },
          snippet: "Safe fixture excerpt",
        },
      ],
    });
    const request = { viewId, excerptComponentId };
    expect(yield* service.replayView(request)).toMatchObject({
      kind: "ready",
      excerptTarget: {
        conversationId: mainCaller.conversationId,
        bindingId: mainCaller.bindingId,
        turnItemId: "linked-turn-item",
        messageId: "original-message",
      },
    });
    expect("excerptTarget" in (yield* service.replayView({ viewId }))).toBe(false);
    yield* sql`UPDATE exodus_source_refs SET revision = 2 WHERE source_id = 'opaque-source-qa'`;
    expect("excerptTarget" in (yield* service.replayView(request))).toBe(false);
  }).pipe(Effect.provide(dbServiceLayer)),
);
