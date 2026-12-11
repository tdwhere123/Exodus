import {
  CommandId,
  EventId,
  NonNegativeInt,
  PositiveInt,
  RequestId,
  type AutomationReportId,
  type ProviderSessionId,
  type RunId,
  type ThreadId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import type { BotDeletionJob } from "@exodus/contracts/bot";
import { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { deleteThreadAttachments } from "../../content/attachment/managedAttachment.ts";
import { tombstoneLiveFormalSources } from "../../source/reader/sourceStore.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { planThreadDeletion } from "../../execution/engine/commands/thread/ThreadDeletion.ts";
import { EventSinkV2 } from "../../execution/engine/commit/EventSink.ts";
import { ProjectionStoreV2 } from "../../execution/engine/projection/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../../execution/engine/sessions/ProviderSessionManager.ts";
import { ThreadManagementService } from "../../execution/engine/threads/ThreadManagementService.ts";
import { isWithinRoot } from "../../platform/filesystem/rootPath.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { readBotById } from "../identity/botStore.ts";
import { findProtectedAttachmentIdsForThreadSegments } from "../../content/rich/richContentLifecycleStore.ts";
import { BotLifecycleParticipants } from "./botLifecycleParticipants.ts";

const privateBindings = (sql: SqlClient.SqlClient, botId: BotId) => sql`
  FROM exodus_execution_bindings AS binding
  WHERE binding.bot_id = ${botId} AND binding.kind IN ('bot_main', 'bot_fork', 'ephemeral_worker')
`;

export const deleteBotSnapshotsInTx = Effect.fn("ExodusLifecycle.deleteBotSnapshots")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const bindings = sql`SELECT binding_id FROM exodus_execution_bindings WHERE bot_id = ${botId}`;
  yield* sql`
      DELETE FROM exodus_execution_adoptions WHERE run_id IN (
        SELECT run_id FROM exodus_execution_snapshots WHERE binding_id IN (${bindings})
      )
    `;
  yield* sql`DELETE FROM exodus_execution_snapshots WHERE binding_id IN (${bindings})`;
});

const deletePrivateAutomationReportsInTx = Effect.fn("ExodusLifecycle.deletePrivateReports")(
  function* (sql: SqlClient.SqlClient, job: BotDeletionJob, now: string) {
    const privateSources = sql`
      SELECT source_id FROM exodus_source_refs
      WHERE owner_kind = 'bot_private' AND owner_id = ${job.botId}
    `;
    yield* sql`
      UPDATE orchestration_events AS event
      SET payload_json = json_object(
        'kind', 'remove',
        'key', json_object('entity', 'automation_report', 'reportId', report.report_id),
        'version', report.version + 1
      )
      FROM exodus_automation_reports AS report
      WHERE report.source_id IN (${privateSources})
        AND event.aggregate_kind = 'exodus'
        AND json_extract(event.payload_json, '$.kind') = 'upsert'
        AND json_extract(event.payload_json, '$.entity.entity') = 'automation_report'
        AND json_extract(event.payload_json, '$.entity.value.reportId') = report.report_id
    `;
    const removed = yield* sql<{ reportId: AutomationReportId; version: number }>`
      DELETE FROM exodus_automation_reports
      WHERE source_id IN (${privateSources})
      RETURNING report_id AS reportId, version
    `;
    if (removed.length === 0) return false;
    const events = yield* OrchestrationEventStore;
    yield* events.appendExodusEvents(
      removed.map(({ reportId, version }) => ({
        eventId: EventId.make(uuidV4Unsafe()),
        requestId: RequestId.make(job.jobId),
        occurredAt: now,
        change: {
          kind: "remove",
          key: { entity: "automation_report", reportId },
          version: PositiveInt.make(version + 1),
        },
      })),
    );
    return true;
  },
);

const cleanupPrivateRecordsInTx = Effect.fn("ExodusLifecycle.cleanupPrivateRecords")(function* (
  job: BotDeletionJob,
) {
  const { botId } = job;
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const participants = yield* BotLifecycleParticipants;
  const bindings = sql`SELECT binding.binding_id ${privateBindings(sql, botId)}`;
  // Startup resumes deletion before the outbox can replay scheduled-tasks.cleanup.
  const owned = yield* privateThreads(sql, botId);
  yield* participants.onDeleteInTx.cleanupScheduledTasks(
    owned.map(({ threadId }) => threadId),
    now,
  );
  yield* sql`DELETE FROM exodus_current_bindings WHERE binding_id IN (${bindings})`;
  yield* sql`
      DELETE FROM exodus_conversation_read_cursors
      WHERE conversation_id IN (
        SELECT conversation_id FROM exodus_conversations WHERE bot_id = ${botId}
      )
    `;
  yield* sql`
      UPDATE exodus_forks
      SET status = 'archived', failure_reason = NULL, version = version + 1, updated_at = ${now}
      WHERE bot_id = ${botId} AND status <> 'archived'
    `;
  yield* sql`DELETE FROM exodus_chapter_anchors WHERE binding_id IN (${bindings})`;
  yield* sql`
      DELETE FROM exodus_handoff_evidence
      WHERE target_binding_id IN (${bindings})
        AND NOT EXISTS (SELECT 1 FROM exodus_forks WHERE handoff_id = exodus_handoff_evidence.handoff_id)
    `;
  yield* sql`
      DELETE FROM exodus_compaction_records
      WHERE binding_id IN (${bindings}) AND NOT EXISTS (
        SELECT 1 FROM exodus_handoff_evidence WHERE compaction_id = exodus_compaction_records.compaction_id
      )
    `;
  yield* sql`
      UPDATE exodus_compaction_records
      SET summary_text = '', session_file = NULL
      WHERE binding_id IN (${bindings})
    `;
  for (const { threadId } of owned) {
    yield* tombstoneLiveFormalSources({
      deletedAt: now,
      nativeKind: "thread_message",
      nativeScopeId: threadId,
    });
  }
  yield* tombstoneLiveFormalSources({
    deletedAt: now,
    ownerKind: "bot_private",
    ownerId: botId,
  });
  yield* sql`
      UPDATE exodus_automation_grants
      SET revoked_at = ${now}, revision = revision + 1, updated_at = ${now}
      WHERE bot_id = ${botId} AND revoked_at IS NULL
    `;
  yield* sql`
      UPDATE exodus_source_disclosure_grants
      SET revoked_at = ${now}, revision = revision + 1, updated_at = ${now}
      WHERE target_bot_id = ${botId} AND revoked_at IS NULL
    `;
  return yield* deletePrivateAutomationReportsInTx(sql, job, now);
});

const realPathIfPresent = Effect.fn("ExodusLifecycle.realPathIfPresent")(function* (
  candidate: string,
) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(candidate).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
});

export const checkedAttachmentConfig = Effect.fn("ExodusLifecycle.checkAttachmentRoot")(
  function* () {
    const config = yield* ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const state = yield* fs.realPath(config.stateDir);
    const root = path.resolve(state, path.relative(config.stateDir, config.attachmentsDir));
    const actual = yield* realPathIfPresent(root);
    if (
      root === state ||
      !isWithinRoot(path, root, state) ||
      (actual !== undefined && actual !== root)
    ) {
      return yield* Effect.fail(
        "Managed attachment directory is outside the canonical state directory",
      );
    }
    return { ...config, attachmentsDir: root };
  },
);

const removeManagedFile = Effect.fn("ExodusLifecycle.removeManagedFile")(function* (
  candidate: string,
  baseDir: string,
  directory: string,
  excludedRoots: ReadonlyArray<string> = [],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!path.isAbsolute(candidate) || !isWithinRoot(path, candidate, directory)) return;
  const base = yield* fs.realPath(baseDir);
  const root = path.resolve(base, path.relative(baseDir, directory));
  if (root === base || !isWithinRoot(path, root, base)) return;
  if ((yield* realPathIfPresent(root)) !== root) return;
  const canonicalCandidate = path.resolve(root, path.relative(directory, candidate));
  if (root === canonicalCandidate || !isWithinRoot(path, canonicalCandidate, root)) return;
  if (excludedRoots.some((workspace) => isWithinRoot(path, canonicalCandidate, workspace))) return;
  const actual = yield* realPathIfPresent(canonicalCandidate);
  if (actual !== canonicalCandidate) return;
  const info = yield* fs.stat(actual).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
  );
  if (info?.type === "File") yield* fs.remove(actual, { force: true });
});

export const stopActiveRuns = Effect.fn("ExodusLifecycle.stopActiveRuns")(function* (
  job: BotDeletionJob,
) {
  const sql = yield* SqlClient.SqlClient;
  const manager = Option.getOrUndefined(yield* Effect.serviceOption(ProviderSessionManagerV2));
  const threads = Option.getOrUndefined(yield* Effect.serviceOption(ThreadManagementService));
  const ownedThreads = sql`SELECT thread_id FROM exodus_execution_bindings WHERE bot_id = ${job.botId}`;
  const active = yield* sql<{
    threadId: ThreadId;
    runId: RunId;
    status: string;
    queueRevision: number;
  }>`
      SELECT thread_id AS threadId, run_id AS runId, status,
             COALESCE(json_extract(payload_json, '$.queueRevision'), 0) AS queueRevision
      FROM orchestration_v2_projection_runs
      WHERE thread_id IN (${ownedThreads})
        AND status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
      ORDER BY thread_id, ordinal
    `;
  if (
    threads === undefined &&
    active.some((run) => run.status === "queued" || manager === undefined)
  ) {
    return yield* Effect.fail("Native runtime is required to stop active Bot runs");
  }
  if (threads !== undefined) {
    for (const { threadId, runId, status, queueRevision } of active) {
      if (status !== "queued") continue;
      yield* threads.dispatch({
        type: "queued-run.cancel",
        commandId: CommandId.make(`bot-deletion:${job.jobId}:cancel:${runId}:${queueRevision}`),
        threadId,
        runId,
        expectedRevision: NonNegativeInt.make(queueRevision),
      });
    }
    for (const threadId of new Set(
      active.filter((run) => run.status !== "queued").map((run) => run.threadId),
    )) {
      yield* threads.dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`bot-deletion:${job.jobId}:stop:${threadId}`),
        threadId,
        reason: "Bot permanently deleted",
      });
    }
  }
  if (manager !== undefined) {
    const sessions = yield* sql<{ threadId: ThreadId; sessionId: ProviderSessionId }>`
        SELECT thread_id AS threadId, provider_session_id AS sessionId
        FROM orchestration_v2_projection_provider_session_bindings
        WHERE thread_id IN (${ownedThreads})
        UNION
        SELECT thread_id AS threadId, provider_session_id AS sessionId
        FROM orchestration_v2_projection_provider_threads
        WHERE thread_id IN (${ownedThreads}) AND provider_session_id IS NOT NULL
      `;
    for (const { threadId, sessionId } of sessions) {
      yield* manager.detach({
        providerSessionId: sessionId,
        threadId,
        detail: "Bot permanently deleted",
        revokeMcpCredential: true,
      });
    }
  }
});

const privateThreads = (sql: SqlClient.SqlClient, botId: BotId) => sql<{ threadId: ThreadId }>`
    SELECT binding.thread_id AS threadId ${privateBindings(sql, botId)} ORDER BY binding.thread_id
  `;

export const deletePrivateSessions = Effect.fn("ExodusLifecycle.deletePrivateSessions")(function* (
  job: BotDeletionJob,
) {
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const projection = yield* ProjectionStoreV2;
  const events = yield* EventSinkV2;
  const idAllocator = yield* IdAllocatorV2;
  const privateThreadIds = sql`SELECT binding.thread_id ${privateBindings(sql, job.botId)}`;
  const files = yield* sql<{ sessionFile: string }>`
      WITH pi_files AS (
        SELECT thread_id, json_extract(payload_json, '$.nativeThreadRef.nativeId') AS session_file
        FROM orchestration_v2_projection_provider_threads WHERE driver = 'pi'
        UNION
        SELECT thread_id, session_file FROM exodus_compaction_records WHERE session_file IS NOT NULL
      )
      SELECT DISTINCT session_file AS sessionFile FROM pi_files AS file
      WHERE file.thread_id IN (${privateThreadIds}) AND file.session_file IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM pi_files AS other
          WHERE other.session_file = file.session_file
            AND (other.thread_id IS NULL OR other.thread_id NOT IN (${privateThreadIds}))
        )
    `;
  if (files.length > 0) {
    const config = yield* ServerConfig;
    const participants = yield* BotLifecycleParticipants;
    const managedSessionDirs = participants.onDeleteResources.resolveSessionDirectories(
      config.baseDir,
      path,
    );
    const workspaceRows = yield* sql<{ cwd: string }>`
        SELECT workspace_root AS cwd FROM projection_projects WHERE deleted_at IS NULL
      `;
    const workspaces = (yield* Effect.forEach(workspaceRows, ({ cwd }) =>
      realPathIfPresent(cwd),
    )).filter((cwd) => cwd !== undefined);
    for (const { sessionFile } of files) {
      if (path.extname(sessionFile) !== ".jsonl") continue;
      for (const managedDir of managedSessionDirs) {
        yield* removeManagedFile(sessionFile, config.baseDir, managedDir, workspaces);
      }
    }
  }

  for (const { threadId } of yield* privateThreads(sql, job.botId)) {
    const [native] = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId} AND deleted_at IS NULL
      `;
    if (native !== undefined) {
      const records = yield* projection.getThreadRecords(threadId, [
        "runs",
        "attempts",
        "nodes",
        "runtimeRequests",
        "subagents",
        "providerSessions",
      ]);
      const commandId = CommandId.make(`bot-deletion:${job.jobId}:delete:${threadId}`);
      // Plan only this owned thread. Generic deletion also walks native side chats.
      const plan = yield* planThreadDeletion({
        command: { type: "thread.delete", threadId, commandId },
        projection: records,
        attachmentIds: [],
        now: yield* DateTime.now,
        idAllocator,
      });
      yield* events.writeWithEffects({ commandId, ...plan });
    }
  }
  if (yield* sql.withTransaction(cleanupPrivateRecordsInTx(job))) {
    const domainEvents = yield* OrchestrationEventStore;
    yield* domainEvents.notifyExodusCommitted;
  }
});

export const deleteAttachmentsAndAvatar = Effect.fn("ExodusLifecycle.deleteAttachmentsAndAvatar")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const projection = yield* ProjectionStoreV2;
    const checked = yield* checkedAttachmentConfig();
    const owned = (yield* privateThreads(sql, botId)).map(({ threadId }) => threadId);
    const protectedIds = yield* findProtectedAttachmentIdsForThreadSegments(owned);
    const deletedAt = DateTime.formatIso(yield* DateTime.now);
    for (const threadId of owned) {
      const attachmentIds = yield* projection.getThreadAttachmentIds(threadId);
      for (const attachmentId of attachmentIds) {
        if (protectedIds.has(attachmentId)) continue;
        yield* tombstoneLiveFormalSources({ deletedAt, attachmentId });
      }
      yield* deleteThreadAttachments(
        threadId,
        attachmentIds.filter((id) => !protectedIds.has(id)),
      ).pipe(
        Effect.provideService(ServerConfig, checked),
        Effect.provideService(FileSystem.FileSystem, fs),
      );
    }
    const bot = yield* readBotById(botId);
    if (bot?.avatar == null) return;
    const [otherBot] = yield* sql`
      SELECT 1 FROM exodus_bots WHERE bot_id <> ${botId} AND avatar = ${bot.avatar}
    `;
    if (otherBot === undefined) {
      const avatar = path.resolve(checked.stateDir, bot.avatar);
      yield* removeManagedFile(avatar, checked.stateDir, path.join(checked.stateDir, "avatars"));
    }
  },
);
