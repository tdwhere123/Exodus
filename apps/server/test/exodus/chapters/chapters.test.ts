import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ProviderThreadId, RunId, ThreadId, TurnItemId } from "@exodus/contracts";
import {
  AnchorId,
  BindingId,
  BotId,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  CommandEnvelope,
  CompactionId,
  ConversationId,
  EntityVersion,
  HandoffId,
  RequestId,
  Revision,
  SourceId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../src/persistence/Migrations.ts";
import { admissionLayer } from "../admission/Admission.testkit.ts";
import { CommandAdmission } from "../../../src/exodus/admission/CommandAdmission.ts";
import * as DomainEvents from "../../../src/exodus/persistence/DomainEvents.ts";
import * as ChapterService from "../../../src/exodus/chapters/chapterService.ts";
import * as ChapterStore from "../../../src/exodus/chapters/chapterStore.ts";

const T0 = "2026-11-24T10:00:00.000Z";
const T1 = "2026-11-24T10:05:00.000Z";
const T2 = "2026-11-24T11:00:00.000Z";
const NEXT_DAY_T = "2026-11-25T09:00:00.000Z";

const BOT_ID = BotId.make("bot-1");
const CONV_MAIN = ConversationId.make("conv-main");
const CONV_OTHER = ConversationId.make("conv-other");
const BIND_1 = BindingId.make("bind-seg-1");
const BIND_2 = BindingId.make("bind-seg-2");
const BIND_WORKER = BindingId.make("bind-worker");
const THREAD_1 = ThreadId.make("thread-seg-1");
const THREAD_2 = ThreadId.make("thread-seg-2");
const THREAD_WORKER = ThreadId.make("thread-worker");
const PROJ_1 = ProjectId.make("proj-1");

const testLayer = Layer.mergeAll(ChapterService.layer, admissionLayer).pipe(
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

function seedNativeTurnItem(
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: ThreadId;
    readonly runId: string;
    readonly runStatus?: string;
    readonly turnItemId: string;
    readonly ordinal: number;
    readonly text: string;
    readonly timestamp: string;
    readonly role?: "user" | "assistant";
  },
) {
  const itemType = input.role === "assistant" ? "assistant_message" : "user_message";
  const payload = JSON.stringify({
    id: input.turnItemId,
    threadId: input.threadId,
    runId: input.runId,
    nodeId: null,
    parentItemId: null,
    type: itemType,
    status: "completed",
    ordinal: input.ordinal,
    updatedAt: input.timestamp,
    startedAt: input.timestamp,
    messageId: `msg-${input.turnItemId}`,
    text: input.text,
    attachments: [],
  });
  return Effect.gen(function* () {
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, provider_thread_id, status,
        requested_at, completed_at, payload_json, provider_instance_id
      ) VALUES (
        ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', 'pi-thr-1',
        ${input.runStatus ?? "completed"}, ${input.timestamp}, ${input.timestamp},
        '{}', 'pi-default'
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
        parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
      ) VALUES (
        ${input.turnItemId}, ${input.threadId}, ${input.runId}, NULL, 'pi-thr-1', NULL,
        NULL, ${input.ordinal}, ${itemType}, 'completed', ${input.timestamp}, ${payload}, 0
      )
    `;
  });
}

const seedFixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES (${BOT_ID}, 'Orchid', 'sage', 'active', 1, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      (${CONV_MAIN}, 'main', ${BOT_ID}, NULL, 1, ${T0}, ${T0}),
      (${CONV_OTHER}, 'fork', ${BOT_ID}, NULL, 1, ${T0}, ${T0})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES
      (${BIND_1}, ${CONV_MAIN}, ${BOT_ID}, 'bot_main', 1, NULL, '/scratch', ${THREAD_1}, 'valid', 1, ${T0}, ${T0}),
      (${BIND_2}, ${CONV_MAIN}, ${BOT_ID}, 'bot_main', 2, ${PROJ_1}, '/proj-1', ${THREAD_2}, 'valid', 1, ${T2}, ${T2}),
      (${BIND_WORKER}, ${CONV_MAIN}, ${BOT_ID}, 'ephemeral_worker', 1, NULL, '/scratch', ${THREAD_WORKER}, 'valid', 1, ${T1}, ${T1})
  `;
  yield* seedNativeTurnItem(sql, {
    threadId: THREAD_1,
    runId: "run-1",
    turnItemId: "item-1",
    ordinal: 1,
    text: "Early scratch question",
    timestamp: T0,
  });
  yield* seedNativeTurnItem(sql, {
    threadId: THREAD_1,
    runId: "run-1-rb",
    runStatus: "rolled_back",
    turnItemId: "item-1-rolled-back",
    ordinal: 2,
    text: "Should never appear",
    timestamp: T1,
  });
  yield* seedNativeTurnItem(sql, {
    threadId: THREAD_WORKER,
    runId: "run-w",
    turnItemId: "item-worker",
    ordinal: 1,
    text: "Worker private note",
    timestamp: T1,
  });
  yield* seedNativeTurnItem(sql, {
    threadId: THREAD_2,
    runId: "run-2",
    turnItemId: "item-2",
    ordinal: 1,
    text: "Switched into project one",
    timestamp: T2,
  });
  yield* seedNativeTurnItem(sql, {
    threadId: THREAD_2,
    runId: "run-3",
    turnItemId: "item-3",
    ordinal: 2,
    text: "Next day follow-up",
    timestamp: NEXT_DAY_T,
  });
  return sql;
});

function makeCommandEnvelope(
  requestId: string,
  command:
    | typeof ChapterCreateMarkCommand
    | typeof ChapterRenameMarkCommand
    | typeof ChapterDeleteMarkCommand,
  expectedVersion: EntityVersion | null,
  payload: CommandEnvelope["payload"],
): CommandEnvelope {
  return {
    requestId: RequestId.make(requestId),
    command,
    expectedVersion,
    payload,
  };
}

describe("Exodus chapter store & service", () => {
  it.effect(
    "manages user marks CRUD with optimistic version checks, command admission events, and visibility filtering",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedFixture;
        const service = yield* ChapterService.ChapterService;
        const admission = yield* CommandAdmission;

        // Cross-binding entries exclude ephemeral workers and rolled-back runs.
        const entries = yield* sql.withTransaction(
          ChapterStore.readConversationTimelineEntriesInTx(sql, CONV_MAIN),
        );
        expect(entries?.entries.map((entry) => entry.turnItemId)).toEqual([
          "item-1",
          "item-2",
          "item-3",
        ]);
        expect(entries?.entries.map((entry) => entry.displayOrder)).toEqual([0, 1, 2]);

        // Rejects binding/turn mismatches and rolled-back items.
        const errRolledBack = yield* Effect.flip(
          service.createUserMark({
            conversationId: CONV_MAIN,
            bindingId: BIND_1,
            turnItemId: TurnItemId.make("item-1-rolled-back"),
            title: "Hidden mark",
          }),
        );
        expect(errRolledBack).toEqual({ _tag: "target_invalidated" });

        const errWorkerBinding = yield* Effect.flip(
          service.createUserMark({
            conversationId: CONV_MAIN,
            bindingId: BIND_WORKER,
            turnItemId: TurnItemId.make("item-worker"),
            title: "Worker mark",
          }),
        );
        expect(errWorkerBinding).toEqual({ _tag: "target_invalidated" });

        // Create mark via CommandAdmission so event & receipt commit atomically.
        const createHandler = ChapterService.chapterCommandHandlers.get(ChapterCreateMarkCommand)!;
        const createReceipt = yield* admission.admit(
          makeCommandEnvelope("req-create-1", ChapterCreateMarkCommand, null, {
            conversationId: CONV_MAIN,
            bindingId: BIND_1,
            turnItemId: "item-1",
            title: "Kickoff decision",
          }),
          createHandler(
            makeCommandEnvelope("req-create-1", ChapterCreateMarkCommand, null, {
              conversationId: CONV_MAIN,
              bindingId: BIND_1,
              turnItemId: "item-1",
              title: "Kickoff decision",
            }),
          ),
        );
        expect(createReceipt.outcome.kind).toBe("success");
        if (createReceipt.outcome.kind !== "success") {
          throw new Error("Expected create receipt to succeed");
        }
        const createdAnchor = createReceipt.outcome.value as {
          anchorId: string;
          displayOrder: number;
          version: number;
        };
        expect(createdAnchor.displayOrder).toBe(0);
        expect(createdAnchor.version).toBe(1);

        // Stale rename fails with version_conflict; matching rename increments version.
        const conflict = yield* Effect.flip(
          service.renameMark({
            anchorId: AnchorId.make(createdAnchor.anchorId),
            title: "Renamed early",
            expectedVersion: EntityVersion.make(2),
          }),
        );
        expect(conflict).toEqual({
          _tag: "version_conflict",
          expectedVersion: 2,
          actualVersion: 1,
        });

        const renameHandler = ChapterService.chapterCommandHandlers.get(ChapterRenameMarkCommand)!;
        const renameEnvelope = makeCommandEnvelope(
          "req-rename-1",
          ChapterRenameMarkCommand,
          EntityVersion.make(1),
          {
            anchorId: createdAnchor.anchorId,
            title: "Kickoff architecture decision",
            expectedVersion: 1,
          },
        );
        const renamedReceipt = yield* admission.admit(
          renameEnvelope,
          renameHandler(renameEnvelope),
        );
        expect(renamedReceipt.outcome.kind).toBe("success");
        if (renamedReceipt.outcome.kind !== "success") {
          throw new Error("Expected rename receipt to succeed");
        }
        const renamedAnchor = renamedReceipt.outcome.value as { version: number; title: string };
        expect(renamedAnchor.version).toBe(2);
        expect(renamedAnchor.title).toBe("Kickoff architecture decision");

        // Soft-delete preserves SQLite tombstone while removing from active list.
        const deleteHandler = ChapterService.chapterCommandHandlers.get(ChapterDeleteMarkCommand)!;
        const deleteEnvelope = makeCommandEnvelope(
          "req-delete-1",
          ChapterDeleteMarkCommand,
          EntityVersion.make(2),
          {
            anchorId: createdAnchor.anchorId,
            expectedVersion: 2,
          },
        );
        yield* admission.admit(deleteEnvelope, deleteHandler(deleteEnvelope));

        const active = yield* service.listConversationAnchors(CONV_MAIN);
        expect(active).toEqual([]);

        const storedRow = yield* ChapterStore.readChapterAnchorByIdInTx(
          sql,
          AnchorId.make(createdAnchor.anchorId),
        );
        expect(storedRow?.deletedAt).not.toBeNull();
        expect(storedRow?.version).toBe(3);

        // Deleting or renaming an already soft-deleted mark returns target_invalidated.
        const postDelete = yield* Effect.flip(
          service.deleteUserMark({
            anchorId: AnchorId.make(createdAnchor.anchorId),
            expectedVersion: EntityVersion.make(3),
          }),
        );
        expect(postDelete).toEqual({ _tag: "target_invalidated" });

        // Verify domain events were appended in sequence (upsert v1, upsert v2, remove v3).
        const page = yield* DomainEvents.readPage(sql, {
          afterSequence: 0,
          throughSequence: 100,
          limit: 20,
        });
        expect(page).toHaveLength(3);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "creates idempotent deterministic auto-markers (project switch, date boundary, compaction hint) and enforces edit permissions",
    () =>
      Effect.gen(function* () {
        const sql = yield* seedFixture;
        const service = yield* ChapterService.ChapterService;

        // 1. Project switch marker is deterministic and idempotent per (conversation, binding, project).
        const switch1 = yield* service.recordProjectSwitch({
          conversationId: CONV_MAIN,
          bindingId: BIND_2,
          projectId: PROJ_1,
          previousProjectId: null,
          projectName: "Core Backend",
          turnItemId: TurnItemId.make("item-2"),
        });
        expect(switch1.created).toBe(true);
        expect(switch1.anchor.kind).toBe("project_switch");
        expect(switch1.anchor.title).toBe("Core Backend");
        expect(switch1.anchor.displayOrder).toBe(1);
        expect(switch1.anchor.metadata.previousProjectId).toBeNull();

        const switchDup = yield* service.recordProjectSwitch({
          conversationId: CONV_MAIN,
          bindingId: BIND_2,
          projectId: PROJ_1,
          previousProjectId: null,
          projectName: "Core Backend",
        });
        expect(switchDup.created).toBe(false);
        expect(switchDup.anchor.anchorId).toBe(switch1.anchor.anchorId);

        // Auto-markers (project_switch & date_boundary) can be renamed, but never deleted by user.
        const renamedSwitch = yield* service.renameMark({
          anchorId: switch1.anchor.anchorId,
          title: "Backend workspace",
          expectedVersion: switch1.anchor.version,
        });
        expect(renamedSwitch.anchor.title).toBe("Backend workspace");

        const deleteSwitchErr = yield* Effect.flip(
          service.deleteUserMark({
            anchorId: switch1.anchor.anchorId,
            expectedVersion: renamedSwitch.anchor.version,
          }),
        );
        expect(deleteSwitchErr).toEqual({ _tag: "permission_denied" });

        // 2. Date boundary: no marker on the initial day, one idempotent marker on the next UTC day.
        const sameDay = yield* service.recordDateBoundaryIfNeeded({
          conversationId: CONV_MAIN,
          bindingId: BIND_1,
          turnItemId: TurnItemId.make("item-1"),
          anchoredAt: T0,
        });
        expect(sameDay.created).toBe(false);
        expect(sameDay.anchor).toBeNull();

        const nextDay = yield* service.recordDateBoundaryIfNeeded({
          conversationId: CONV_MAIN,
          bindingId: BIND_2,
          turnItemId: TurnItemId.make("item-3"),
          anchoredAt: NEXT_DAY_T,
        });
        expect(nextDay.created).toBe(true);
        expect(nextDay.anchor?.kind).toBe("date_boundary");
        expect(nextDay.anchor?.title).toBe("2026-11-25");
        expect(nextDay.anchor?.metadata.dateKey).toBe("2026-11-25");
        expect(nextDay.anchor?.displayOrder).toBe(2);

        const nextDayRepeat = yield* service.recordDateBoundaryIfNeeded({
          conversationId: CONV_MAIN,
          bindingId: BIND_2,
          turnItemId: TurnItemId.make("item-3"),
          anchoredAt: "2026-11-25T18:30:00.000Z",
        });
        expect(nextDayRepeat.created).toBe(false);
        expect(nextDayRepeat.anchor?.anchorId).toBe(nextDay.anchor?.anchorId);

        // 3. Compaction hint links persisted compaction record + forbids rename/delete.
        const compactionId = CompactionId.make("compact-1");
        yield* ChapterStore.insertCompactionRecordInTx(sql, {
          compactionId,
          conversationId: CONV_MAIN,
          bindingId: BIND_2,
          threadId: THREAD_2,
          settledRunId: RunId.make("run-2"),
          providerThreadId: ProviderThreadId.make("pi-thr-2"),
          sessionFile: "/tmp/pi-seg-2.jsonl",
          piEntryId: "entry-42",
          firstKeptEntryId: "entry-30",
          summaryText: "  Consolidated early repository inspection   and benchmark notes.  ",
          coveredRunOrdinalFrom: 1,
          coveredRunOrdinalTo: 2,
          constituentSources: [
            {
              sourceId: SourceId.make("src-msg-2"),
              revision: Revision.make(1),
            },
          ],
          beforeTokenCount: 12000,
          afterTokenCount: 2400,
          createdAt: T2,
        });

        const storedCompactions = yield* ChapterStore.readCompactionRecordsByBinding(
          sql,
          CONV_MAIN,
          BIND_2,
        );
        expect(storedCompactions).toHaveLength(1);
        expect(storedCompactions[0]?.beforeTokenCount).toBe(12000);

        const hint = yield* service.recordCompactionHint({
          conversationId: CONV_MAIN,
          compactionId,
          turnItemId: TurnItemId.make("item-2"),
        });
        expect(hint.created).toBe(true);
        expect(hint.anchor.kind).toBe("compaction_hint");
        expect(hint.anchor.metadata.compactionId).toBe(compactionId);
        expect(hint.anchor.metadata.summaryPreview).toBe(
          "Consolidated early repository inspection and benchmark notes.",
        );

        const renameHintErr = yield* Effect.flip(
          service.renameMark({
            anchorId: hint.anchor.anchorId,
            title: "Forbidden rename",
            expectedVersion: hint.anchor.version,
          }),
        );
        expect(renameHintErr).toEqual({ _tag: "permission_denied" });

        // Missing or cross-conversation compaction fails cleanly.
        const missingCompaction = yield* Effect.flip(
          service.recordCompactionHint({
            conversationId: CONV_OTHER,
            compactionId,
          }),
        );
        expect(missingCompaction).toEqual({ _tag: "target_invalidated" });

        // 4. Handoff evidence round-trip + delivery update.
        const handoffId = HandoffId.make("handoff-1");
        yield* ChapterStore.insertHandoffEvidenceInTx(sql, {
          handoffId,
          conversationId: CONV_MAIN,
          sourceBindingId: BIND_1,
          targetBindingId: BIND_2,
          targetRunId: null,
          reason: "project_switch_resume",
          compactionId,
          includedSources: [],
          excludedSources: [
            {
              source: {
                sourceId: SourceId.make("src-secret"),
                revision: Revision.make(1),
              },
              reason: "Missing project grant for proj-other",
            },
          ],
          droppedMixedSummary: true,
          summaryDroppedReason: "Summary mixed unauthorized project sources",
          createdAt: T2,
          deliveredAt: null,
        });
        yield* ChapterStore.markHandoffDeliveredInTx(sql, {
          handoffId,
          targetRunId: RunId.make("run-2"),
          deliveredAt: NEXT_DAY_T,
        });
        const handoffs = yield* ChapterStore.readHandoffEvidenceByBinding(sql, BIND_2);
        expect(handoffs).toHaveLength(1);
        expect(handoffs[0]?.droppedMixedSummary).toBe(true);
        expect(handoffs[0]?.targetRunId).toBe("run-2");
        expect(handoffs[0]?.deliveredAt).toBe(NEXT_DAY_T);
      }).pipe(Effect.provide(testLayer)),
  );
});
