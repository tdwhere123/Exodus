import type { MainSendPayload } from "@exodus/contracts/conversation";
import { MatterDraft, MatterText } from "@exodus/contracts/work";
import * as Schema from "effect/Schema";
import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import type { ExecutionSnapshotId } from "@exodus/contracts/execution";
import type { WorkAttemptId, WorkItemId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type {
  MatterCard,
  MatterChange,
  MatterQuery,
  MatterQueryResult,
  WorkItem,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { workbenchReferences } from "../document/workbenchDocuments.ts";
import { humanVisibleWorkPredicate } from "../item/history/workHotProjection.ts";
import type { FrozenWorkerDispatchActor } from "../../access/project-grants/projectGrantRequestStore.ts";
import { makeWorkflowAuthority } from "../../execution/binding/continuation/workflowAuthority.ts";
import { authorizeHumanSourceRead } from "../../access/disclosure/SourceAuthorization.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import {
  checkWorkbenchVersionsInTx,
  prepareWorkbenchVersions,
  type PreparedWorkbenchVersion,
} from "../document/workbenchVersions.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import {
  openHumanBodyReader,
  readUnifiedBodyPage,
} from "../../source/reader/UnifiedSourceReader.ts";

const invalid = { _tag: "target_invalidated" } as const;
const denied = { _tag: "permission_denied" } as const;

export const canRequestMatterWork = (status: MatterCard["status"]) =>
  status === "active" || status === "ongoing";

export const acceptsMatterWorkInTx = Effect.fn("MatterWork.accepts")(function* (matterId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ status: MatterCard["status"] }>`
    SELECT status FROM exodus_matters WHERE matter_id=${matterId}`;
  return row !== undefined && canRequestMatterWork(row.status);
});

export type PreparedMatterWork = {
  readonly matterId: string;
  readonly documents: readonly PreparedWorkbenchVersion[];
};

const decodeDraft = Schema.decodeEffect(Schema.fromJsonString(MatterDraft));
const encodeBasis = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      goal: MatterText.fields.goal,
      decisions: MatterText.fields.decisions,
      next: MatterText.fields.next,
      sources: MatterDraft.fields.sources,
      documents: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            documentId: Schema.String,
            digest: Schema.String,
            locationDigest: Schema.String,
          }),
        ),
      ),
    }),
  ),
);
const matterAction = Effect.fn("MatterWork.action")(function* (matterId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    version: number;
    status: MatterCard["status"];
    draft: string;
  }>`
    SELECT version, status, draft_json AS draft
    FROM exodus_matters WHERE matter_id=${matterId}`;
  if (!row || !canRequestMatterWork(row.status)) return yield* Effect.fail(invalid);
  const draft = yield* decodeDraft(row.draft).pipe(Effect.mapError(() => invalid));
  return { version: row.version, ...draft };
});

const prepareMatterDocuments = Effect.fn("MatterWork.prepareDocuments")(function* (
  matterId: string,
) {
  const { documentIds } = yield* matterAction(matterId);
  return { matterId, documents: yield* prepareWorkbenchVersions(documentIds) };
});

export const prepareRequestMatterWork = Effect.fn("MatterWork.prepareRequest")(function* (
  matterId: string,
  principal?: VerifiedHumanPrincipal,
) {
  // Main's service can exist without a database in lightweight callers. A new
  // explicit delegation still needs both the verified session and its database.
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql) || !isVerifiedHumanOperatePrincipal(principal))
    return yield* Effect.fail(denied);
  return yield* Effect.gen(function* () {
    const { documentIds } = yield* matterAction(matterId);
    if (documentIds.length && !principal.scopes.includes(AuthFilesystemReadScope))
      return yield* Effect.fail(denied);
    return { matterId, documents: yield* prepareWorkbenchVersions(documentIds) };
  }).pipe(Effect.provideService(SqlClient.SqlClient, sql.value));
});

export const prepareAssignedMatterWork = Effect.fn("MatterWork.prepareAssigned")(function* (
  workItemId: WorkItemId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [request] = yield* sql<{ matterId: string }>`
    SELECT matter_id AS matterId FROM exodus_matter_work_requests WHERE work_item_id=${workItemId}`;
  return request ? yield* prepareMatterDocuments(request.matterId) : undefined;
});

export const prepareClaimMatterWork = Effect.fn("MatterWork.prepareClaim")(function* (
  actor: FrozenWorkerDispatchActor,
) {
  if (actor.kind !== "bot") return undefined;
  const sql = yield* SqlClient.SqlClient;
  const [request] = yield* sql<{ matterId: string }>`
    SELECT r.matter_id AS matterId FROM exodus_execution_snapshots s
    JOIN exodus_matter_work_requests r ON r.snapshot_id=s.snapshot_id
    WHERE s.run_id=${actor.runId} AND json_extract(s.snapshot_json,'$.matterWorkMessageId') IS NOT NULL`;
  return request ? yield* prepareMatterDocuments(request.matterId) : undefined;
});

// Only the host can resolve a workflow's delivery, including child runs and broadcasts.
export const workflowMatterIdInTx = Effect.fn("MatterWork.workflowMatter")(function* (
  runId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const authority = yield* (yield* makeWorkflowAuthority(sql))(runId);
  if (!authority) return yield* Effect.fail(invalid);
  return authority.kind === "automation" ? (authority.delivery.matterId ?? undefined) : undefined;
});

export const prepareAutomaticMatterWork = Effect.fn("MatterWork.prepareAutomatic")(function* (
  actor:
    | { readonly kind: "automation"; readonly matterId?: string }
    | { readonly kind: "workflow_step"; readonly runId: string },
) {
  const id =
    actor.kind === "automation" ? actor.matterId : yield* workflowMatterIdInTx(actor.runId);
  return id === undefined ? undefined : yield* prepareMatterDocuments(id);
});

// Suggestions, display names and progress do not change the instructions for this action.
// The basis is private. Neither the execution snapshot nor the Worker receives the draft.
const actionBasis = Effect.fn("MatterWork.actionBasis")(function* (
  matterId: string,
  prepared: PreparedMatterWork | undefined,
  save = false,
) {
  const row = yield* matterAction(matterId);
  if (prepared && prepared.matterId !== matterId) return yield* Effect.fail(invalid);
  const documents = yield* checkWorkbenchVersionsInTx(
    row.documentIds,
    prepared?.documents ?? [],
    save,
  );
  return {
    version: row.version,
    basis: yield* encodeBasis({
      goal: row.text.goal,
      decisions: row.text.decisions,
      next: row.text.next,
      sources: row.sources,
      ...(documents.length ? { documents } : {}),
    }).pipe(Effect.mapError(() => invalid)),
  };
});

export const requestMatterWorkInTx = Effect.fn("MatterWork.request")(function* (
  snapshotId: ExecutionSnapshotId,
  { matterId, expectedVersion }: NonNullable<MainSendPayload["matterWork"]>,
  prepared?: PreparedMatterWork,
) {
  const sql = yield* SqlClient.SqlClient;
  const { version, basis } = yield* actionBasis(matterId, prepared, true);
  if (version !== expectedVersion)
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion,
      actualVersion: version,
    } as const);
  yield* sql`INSERT INTO exodus_matter_work_requests(snapshot_id,matter_id,matter_version,basis_json)
    VALUES (${snapshotId},${matterId},${version},${basis})`;
});

export const assignAutomaticMatterWorkInTx = Effect.fn("MatterWork.assignAutomatic")(function* (
  actor:
    | { readonly kind: "automation"; readonly deliveryId: string }
    | { readonly kind: "workflow_step"; readonly runId: string },
  snapshotId: ExecutionSnapshotId,
  work: WorkItem,
  prepared: PreparedMatterWork | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  const matterId =
    actor.kind === "workflow_step"
      ? yield* workflowMatterIdInTx(actor.runId)
      : ((yield* sql<{ matterId: string | null }>`
        SELECT json_extract(sealed_action_json, '$.action.matterId') AS matterId
        FROM exodus_observation_deliveries WHERE delivery_id=${actor.deliveryId}
      `)[0]?.matterId ?? undefined);
  if (matterId !== prepared?.matterId) return yield* Effect.fail(invalid);
  if (matterId === undefined) return;
  const { version, basis } = yield* actionBasis(matterId, prepared, true);
  yield* sql`INSERT INTO exodus_matter_work_requests(snapshot_id,matter_id,matter_version,basis_json,work_item_id)
    VALUES (${snapshotId},${matterId},${version},${basis},${work.workItemId})`;
});

export const checkAssignedWorkInTx = Effect.fn("MatterWork.checkAssigned")(function* (
  workItemId: WorkItemId,
  prepared?: PreparedMatterWork,
) {
  const sql = yield* SqlClient.SqlClient;
  const [request] = yield* sql<{ matterId: string; basis: string; invalidated: number }>`
    SELECT matter_id AS matterId, basis_json AS basis, invalidated FROM exodus_matter_work_requests
    WHERE work_item_id=${workItemId}`;
  if (
    request &&
    (request.invalidated ||
      (yield* actionBasis(request.matterId, prepared)).basis !== request.basis)
  )
    return yield* Effect.fail(invalid);
});

// Missing work means the remote path. Never forward this message's delegation to a peer.
export const claimMatterWorkInTx = Effect.fn("MatterWork.claim")(function* (
  actor: Extract<FrozenWorkerDispatchActor, { kind: "bot" }>,
  work: WorkItem | null,
  prepared?: PreparedMatterWork,
) {
  const sql = yield* SqlClient.SqlClient;
  const [pin] = yield* sql<{
    snapshotId: string;
    messageId: string;
    bindingId: string;
    generation: number;
    threadId: string;
  }>`
    SELECT snapshot_id AS snapshotId, binding_id AS bindingId, binding_generation AS generation,
      thread_id AS threadId, json_extract(snapshot_json,'$.matterWorkMessageId') AS messageId
    FROM exodus_execution_snapshots WHERE run_id=${actor.runId}
      AND json_extract(snapshot_json,'$.matterWorkMessageId') IS NOT NULL`;
  if (!pin) return;
  const { caller } = actor;
  if (
    !work ||
    caller.kind !== "bot_main" ||
    caller.bindingId !== pin.bindingId ||
    caller.generation !== pin.generation ||
    caller.threadId !== pin.threadId ||
    work.origin.bindingId !== pin.bindingId ||
    work.origin.messageId !== pin.messageId
  )
    return yield* Effect.fail(denied);
  // A live answer can keep the original run. It cannot reuse a one-message request.
  const [claim] = yield* sql`UPDATE exodus_matter_work_requests SET work_item_id=${work.workItemId}
    WHERE snapshot_id=${pin.snapshotId} AND work_item_id IS NULL
      AND EXISTS (SELECT 1 FROM exodus_runs r WHERE r.run_id=${actor.runId}
        AND r.thread_id=${pin.threadId} AND json_extract(r.payload_json,'$.userMessageId')=${pin.messageId})
      AND NOT EXISTS (SELECT 1 FROM exodus_runtime_interactions i WHERE i.run_id=${actor.runId}
        AND i.kind='user_input')
    RETURNING snapshot_id`;
  if (!claim) return yield* Effect.fail(denied);
  yield* checkAssignedWorkInTx(work.workItemId, prepared);
});

type PendingResult = Extract<MatterQueryResult, { kind: "workResults" }>["items"][number];

// The command receipt records the exact reviewed result. The dispatch receipt still owns
// attempt_id for execution recovery. Delivery and observation do not count as review.
const pendingMatterResults = Effect.fn("MatterWork.pendingResults")(function* (
  principal: VerifiedHumanPrincipal,
  matterId: string,
  attemptId?: WorkAttemptId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<
    Omit<PendingResult, "archived" | "result" | "unavailable" | "isCurrentAttempt"> & {
      archived: number;
      isCurrentAttempt: number;
      sourceId: SourceRevisionRef["sourceId"] | null;
      revision: SourceRevisionRef["revision"] | null;
    }
  >`
    SELECT a.work_item_id AS workItemId, a.attempt_id AS attemptId, a.attempt_ordinal AS ordinal,
      a.terminal_outcome AS outcome, a.is_archived_late_result AS archived,
      CASE WHEN w.current_attempt_id=a.attempt_id THEN 1 ELSE 0 END AS isCurrentAttempt,
      CASE WHEN ${humanVisibleWorkPredicate(sql, sql`w.responsible_bot_id`)} THEN w.responsible_bot_id ELSE NULL END AS responsibleBotId,
      r.matter_version AS matterVersion, a.result_source_id AS sourceId, a.result_source_revision AS revision
    FROM exodus_matter_work_requests r JOIN exodus_work_attempts a ON a.work_item_id=r.work_item_id
    JOIN exodus_work_items w ON w.work_item_id=a.work_item_id
    WHERE r.matter_id=${matterId} AND a.phase='result_committed'
      ${attemptId ? sql`AND a.attempt_id=${attemptId}` : sql``}
      AND NOT EXISTS (
        SELECT 1 FROM exodus_command_receipts c WHERE c.command='matter.acknowledgeResult'
          AND json_extract(c.outcome_json,'$.kind')='success'
          AND json_extract(c.outcome_json,'$.value.reviewedAttemptId')=a.attempt_id
          AND json_extract(c.outcome_json,'$.value.matterId')=r.matter_id
          AND json_extract(c.outcome_json,'$.value.reviewedResult.sourceId') IS a.result_source_id
          AND json_extract(c.outcome_json,'$.value.reviewedResult.revision') IS a.result_source_revision)
    ORDER BY a.updated_at DESC, a.attempt_id DESC`;
  const items: PendingResult[] = [];
  for (const { sourceId, revision, archived, isCurrentAttempt, ...attempt } of rows) {
    let result: SourceRevisionRef | null = null;
    if (sourceId !== null && revision !== null) {
      const source = yield* lookupFormalSource(sourceId);
      if (
        source &&
        !source.deletedAt &&
        source.publicationStatus === "committed" &&
        source.locator.kind === "thread_message" &&
        source.revision === revision &&
        source.owner.kind === "restricted_work" &&
        source.owner.workItemId === attempt.workItemId &&
        source.author.kind === "worker" &&
        source.author.attemptId === attempt.attemptId &&
        (yield* authorizeHumanSourceRead(principal, source)).decision === "allow"
      )
        result = { sourceId, revision };
    }
    items.push({
      ...attempt,
      archived: !!archived,
      isCurrentAttempt: isCurrentAttempt === 1,
      result,
      unavailable: sourceId !== null && result === null,
    });
  }
  return items;
});

export const queryMatterWorkResults = Effect.fn("MatterWork.queryResults")(function* (
  principal: VerifiedHumanPrincipal,
  input: Extract<MatterQuery, { action: "workResults" | "readWorkResult" }>,
) {
  if (input.action === "workResults") {
    const sql = yield* SqlClient.SqlClient;
    const [matter] = yield* sql`SELECT 1 FROM exodus_matters WHERE matter_id=${input.matterId}`;
    if (!matter) return { kind: "unavailable" } as const;
    const items = yield* pendingMatterResults(principal, input.matterId);
    if (!items.length) return { kind: "workResults", items } as const;
    // Only the list projects adopted versions. Report pages and acknowledgement keep
    // their existing source-only path; one catalog lookup serves all result attempts.
    const documents = yield* sql<{
      workItemId: WorkItemId;
      documentId: string;
      digest: string;
    }>`SELECT r.work_item_id AS workItemId,
      json_extract(d.value,'$.documentId') AS documentId,
      json_extract(d.value,'$.digest') AS digest
      FROM exodus_matter_work_requests r, json_each(r.basis_json,'$.documents') d
      WHERE r.matter_id=${input.matterId} AND r.work_item_id IN ${sql.in(items.map((item) => item.workItemId))}
      ORDER BY r.work_item_id,CAST(d.key AS INTEGER)`;
    if (!documents.length) return { kind: "workResults", items } as const;
    const ids = [...new Set(documents.map((document) => document.documentId))];
    const readable = principal.scopes.includes(AuthFilesystemReadScope)
      ? yield* workbenchReferences((yield* ServerConfig).baseDir, ids)
      : [];
    const titles = new Map(readable.map((ref) => [ref.documentId, ref.title]));
    const byWorkItem = new Map<WorkItemId, (typeof documents)[number][]>();
    for (const document of documents) {
      const refs = byWorkItem.get(document.workItemId) ?? [];
      refs.push(document);
      byWorkItem.set(document.workItemId, refs);
    }
    return {
      kind: "workResults",
      items: items.map((item) => {
        const refs = byWorkItem.get(item.workItemId);
        return !refs
          ? item
          : {
              ...item,
              documents: refs.map(({ documentId, digest }) => {
                const title = titles.get(documentId);
                return title === undefined
                  ? { kind: "unavailable" as const }
                  : { kind: "available" as const, documentId, title, digest };
              }),
            };
      }),
    } as const;
  }
  // Only database-backed thread messages qualify. Check the exact attempt on every page.
  const [item] = yield* pendingMatterResults(principal, input.matterId, input.attemptId);
  if (
    !item?.result ||
    item.result.sourceId !== input.result.sourceId ||
    item.result.revision !== input.result.revision
  )
    return { kind: "unavailable" } as const;
  const reader = yield* openHumanBodyReader(principal);
  const page = yield* reader.read({
    sourceRef: item.result.sourceId,
    revision: item.result.revision,
    cursor: input.cursor,
    limit: 8192,
  });
  return { kind: "readWorkResult", page } as const;
});

export const acknowledgeMatterResult = Effect.fn("MatterWork.acknowledge")(function* (
  principal: VerifiedHumanPrincipal,
  input: Extract<MatterChange, { action: "acknowledgeResult" }>,
) {
  const [item] = yield* pendingMatterResults(principal, input.matterId, input.attemptId);
  if (
    !item ||
    item.unavailable ||
    item.outcome === "unknown" ||
    item.result?.sourceId !== input.result?.sourceId ||
    item.result?.revision !== input.result?.revision
  )
    return yield* Effect.fail(invalid);
  if (item.result) {
    // The underlying message may have been removed since the user opened the report.
    const source = yield* lookupFormalSource(item.result.sourceId);
    if (!source || (yield* readUnifiedBodyPage(source, { offset: 0, limit: 1 })).kind !== "page")
      return yield* Effect.fail(invalid);
  }
  return { matterId: input.matterId, version: input.expectedVersion };
});
