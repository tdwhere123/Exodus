import {
  BotId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ExecutionSnapshot,
  type ExecutionServerCommand,
  ToolId,
  type ExecutionSnapshotId,
  type PersonaVersionRefs,
} from "@exodus/contracts/execution";
import { SourceRevisionRef } from "@exodus/contracts/source";
import { WorkerRequiredArtifacts } from "@exodus/contracts/work";
import { isManagedSkill } from "@exodus/shared/exodusSkills";
import type { SqlError } from "effect/sql/SqlError";
import type { ExecutionCallerContext } from "@exodus/contracts/access";

import { restrictFileTaskReviewTools } from "../../access/project-grants/fileTaskReviewScope.ts";
import { isolatedWorkerAttemptId } from "../../workspace/project/store/WorkspaceRuntimePolicy.ts";
import { noPersonaVersions } from "../context/stableContext.ts";
import {
  ContinueContextToolName,
  FileDraftToolName,
  PublicFeedToolName,
} from "../../access/tool-policy/toolCatalog.ts";

export const publicFeedToolId = ToolId.make(`mcp__exodus__${PublicFeedToolName}`);
export const continueContextToolId = ToolId.make(`mcp__exodus__${ContinueContextToolName}`);

type PersonaVersionError = Error & {
  readonly _tag:
    | "PersonaIntegrityError"
    | "PersonaStorageError"
    | "PersonaDocumentTooLargeError"
    | "PersonaKindNotWritableError"
    | "PersonaRevisionNotFoundError";
};

/** @effect-expect-leaking SqlClient */
export class SnapshotPersonaVersions extends Context.Service<
  SnapshotPersonaVersions,
  {
    readonly resolveVersionRefs: (
      botId: BotId,
    ) => Effect.Effect<PersonaVersionRefs, SqlError | PersonaVersionError, SqlClient.SqlClient>;
  }
>()("@exodus/server/execution/binding/executionSnapshots/SnapshotPersonaVersions") {}

const CausalRoot = Schema.Struct({ rootId: Schema.String, depth: Schema.Number });
export const WorkerCausality = Schema.Struct({
  ...CausalRoot.fields,
  roots: Schema.Array(CausalRoot),
});
const StoredExecutionSnapshot = Schema.Struct({
  ...ExecutionSnapshot.fields,
  explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  workerRequiredArtifacts: Schema.optionalKey(WorkerRequiredArtifacts),
  workerOutputSchema: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  workerCausality: Schema.optionalKey(WorkerCausality),
  workflowContinuation: Schema.optionalKey(
    Schema.Struct({ botId: BotId, ancestorBotIds: Schema.Array(BotId) }),
  ),
}).check(Schema.makeFilter(Schema.is(ExecutionSnapshot)));
const SnapshotJson = Schema.fromJsonString(StoredExecutionSnapshot);
const encodeSnapshot = Schema.encodeEffect(SnapshotJson);
const decodeSnapshot = Schema.decodeUnknownEffect(SnapshotJson);

// Only in-process admission can attach a frozen snapshot to a Exodus dispatch.
export class DispatchExecutionSnapshot extends Context.Reference<ExecutionSnapshotId | undefined>(
  "@exodus/server/execution/binding/executionSnapshots/DispatchExecutionSnapshot",
  { defaultValue: () => undefined },
) {}

export type ExecutionSnapshotAdmission = Omit<
  typeof StoredExecutionSnapshot.Type,
  "personaVersionRefs" | "managedSkillVersions"
>;

const loadSnapshotBinding = Effect.fn("ExodusExecutionSnapshots.readBinding")(function* (
  snapshot: ExecutionSnapshotAdmission,
) {
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<{ botId: BotId; kind: ExecutionCallerContext["kind"] }>`
    SELECT binding.bot_id AS botId, binding.kind
    FROM exodus_execution_bindings AS binding
    WHERE binding.binding_id = ${snapshot.bindingId}
      AND binding.generation = ${snapshot.bindingGeneration}
      AND binding.conversation_id IS ${snapshot.conversationId}
      AND binding.project_id IS ${snapshot.projectId}
      AND binding.thread_id = ${snapshot.t3ThreadId}
      AND binding.status = 'valid'
  `;
  return binding;
});

// The snapshot is prepared under the same admission transaction that can commit its receipt and outbox.
export const freezeExecutionSnapshot = Effect.fn("ExodusExecutionSnapshots.freeze")(function* (
  snapshot: ExecutionSnapshotAdmission,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const binding = yield* loadSnapshotBinding(snapshot);
      if (binding === undefined) return false;
      const userMain =
        binding.kind === "bot_main" && (!snapshot.origin || snapshot.origin.kind === "user");
      if (snapshot.matterWorkMessageId && !userMain) return false;
      if (
        snapshot.fileTaskReview &&
        (!userMain ||
          snapshot.projectId === null ||
          snapshot.conversationId === null ||
          snapshot.inboundPeerWorker ||
          snapshot.automationGrant ||
          snapshot.disclosures?.length ||
          snapshot.documentDraft ||
          snapshot.editorDisclosure ||
          snapshot.publicFeedRequest ||
          snapshot.matterWorkMessageId ||
          snapshot.allowedSkillIds.length > 0 ||
          restrictFileTaskReviewTools(snapshot.allowedToolIds).length !==
            snapshot.allowedToolIds.length ||
          !snapshot.allowedToolIds.includes(ToolId.make(`mcp__exodus__${FileDraftToolName}`)))
      )
        return false;
      const feed = snapshot.publicFeedRequest;
      if (
        feed &&
        (!userMain ||
          binding.botId !== feed.botId ||
          !snapshot.allowedToolIds.includes(publicFeedToolId))
      )
        return false;
      // A wake inherits the parent's tools, but cannot act on the initiating user message.
      const allowedToolIds = snapshot.allowedToolIds.filter((id) => {
        if (id === publicFeedToolId) return feed !== undefined;
        if (id === continueContextToolId) return userMain && !feed && !snapshot.matterWorkMessageId;
        return true;
      });
      let personaVersionRefs = noPersonaVersions;
      if (binding.kind !== "ephemeral_worker") {
        const documents = yield* Effect.serviceOption(SnapshotPersonaVersions);
        if (Option.isNone(documents)) return false;
        personaVersionRefs = yield* documents.value.resolveVersionRefs(binding.botId);
      }
      const managedIds = [...new Set(snapshot.allowedSkillIds.filter(isManagedSkill))];
      const grants =
        managedIds.length === 0
          ? []
          : yield* sql<{ skillId: string; version: number }>`
        SELECT skill_id AS skillId, version FROM exodus_bot_skill_configs
        WHERE bot_id=${binding.botId} AND enabled=1 AND skill_id IN ${sql.in(managedIds)}`;
      if (grants.length !== managedIds.length) return false;
      const json = yield* encodeSnapshot({
        ...snapshot,
        allowedToolIds,
        personaVersionRefs,
        ...(grants.length
          ? { managedSkillVersions: Object.fromEntries(grants.map((g) => [g.skillId, g.version])) }
          : {}),
      });
      yield* sql`
      INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
      VALUES (${snapshot.snapshotId}, ${json})
    `;
      return true;
    }),
  );
});

type SnapshotKey = { readonly snapshotId: ExecutionSnapshotId } | { readonly runId: RunId };

export const readExecutionSnapshot = Effect.fn("ExodusExecutionSnapshots.read")(function* (
  key: SnapshotKey,
) {
  const sql = yield* SqlClient.SqlClient;
  const match =
    "snapshotId" in key ? sql`snapshot_id = ${key.snapshotId}` : sql`run_id = ${key.runId}`;
  const [row] = yield* sql<{ snapshot_json: string }>`
    SELECT snapshot_json FROM exodus_execution_snapshots WHERE ${match}
  `;
  return row === undefined ? undefined : yield* decodeSnapshot(row.snapshot_json);
});

export const hasMessageBoundPermission = (snapshot: ExecutionSnapshot | undefined) =>
  !!(
    snapshot?.matterWorkMessageId ||
    snapshot?.publicFeedRequest ||
    snapshot?.editorDisclosure ||
    snapshot?.documentDraft ||
    snapshot?.fileTaskReview
  );

// Main reserves under SQLite. Deferred promotions also enter the native queue without a Main reservation.
export const queueChangesBoundMessage = Effect.fn(
  "ExodusExecutionSnapshots.queueChangesBoundMessage",
)(function* (command: ExecutionServerCommand) {
  if (command.type !== "queued-run.edit" && command.type !== "queued-message.promote-to-steer")
    return false;
  const runs =
    command.type === "queued-run.edit"
      ? [command.runId]
      : [command.queuedRunId, command.targetRunId];
  for (const runId of runs) {
    if (hasMessageBoundPermission(yield* readExecutionSnapshot({ runId }))) return true;
  }
  return false;
});

export const readAdmittedIsolatedCwd = Effect.fn("ExodusExecutionSnapshots.readIsolatedCwd")(
  function* (thread: {
    readonly projectId: ProjectId | null;
    readonly worktreePath: string | null;
  }) {
    if (
      thread.worktreePath !== null ||
      thread.projectId === null ||
      isolatedWorkerAttemptId(thread.projectId) === undefined
    ) {
      return undefined;
    }
    const snapshotId = yield* DispatchExecutionSnapshot;
    if (snapshotId === undefined) {
      return yield* Effect.fail({
        reason: "missing_record" as const,
        cause: "Isolated worker snapshot was not admitted.",
      });
    }
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    if (Option.isNone(sql)) {
      return yield* Effect.fail({
        reason: "snapshot_read" as const,
        cause: "Sql client unavailable.",
      });
    }
    const snapshot = yield* readExecutionSnapshot({ snapshotId }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql.value),
      Effect.mapError((cause) => ({ reason: "snapshot_read" as const, cause })),
    );
    if (snapshot === undefined) {
      return yield* Effect.fail({
        reason: "missing_record" as const,
        cause: "Isolated worker snapshot was not found.",
      });
    }
    return snapshot.workspaceIdentity.cwd;
  },
);

export const associateExecutionRun = Effect.fn("ExodusExecutionSnapshots.associateRun")(
  function* (input: {
    readonly snapshotId: ExecutionSnapshotId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`
    UPDATE exodus_execution_snapshots SET run_id = ${input.runId}
    WHERE snapshot_id = ${input.snapshotId} AND thread_id = ${input.threadId}
      AND (run_id IS NULL OR run_id = ${input.runId})
      AND EXISTS (
        SELECT 1 FROM exodus_execution_bindings AS binding
        WHERE binding.binding_id = exodus_execution_snapshots.binding_id
          AND binding.generation = exodus_execution_snapshots.binding_generation
          AND binding.thread_id = exodus_execution_snapshots.thread_id AND binding.status = 'valid'
      )
    RETURNING snapshot_id
  `;
    return rows.length === 1;
  },
);
