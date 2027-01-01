// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  DraftProposalRejectedError,
  type DraftProposalSubmitInput,
  DraftTaskReview,
  DraftTaskReviewFile,
  DraftTaskReviewReceipt,
  type DraftTaskReviewView,
} from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { WorkspaceFileSystem } from "../fs/WorkspaceFileSystem.ts";
import {
  interruptedDraftTaskReviewProgress,
  readDraftTaskReviewReceipt,
} from "./draftTaskReviewReceipt.ts";

const maxFiles = 8;
const recentLimit = 4;
const textLimit = 65_536;
const bytesLimit = 256 * 1_024;
const manifestLimit = 2 * 1_024 * 1_024;
const ManifestFile = DraftTaskReviewFile.mapFields(({ content: _content, ...fields }) => fields);
const Manifest = DraftTaskReview.mapFields(
  ({ manifestDigest: _digest, files: _files, ...fields }) => ({
    ...fields,
    files: Schema.Array(ManifestFile).check(Schema.isMinLength(1), Schema.isMaxLength(maxFiles)),
  }),
);
const ManifestJson = Schema.fromJsonString(Manifest);
const encodeManifest = Schema.encodeEffect(ManifestJson);
const encodeOutcomes = Schema.encodeEffect(
  Schema.fromJsonString(DraftTaskReviewReceipt.fields.outcomes),
);
const decodeManifest = Schema.decodeUnknownOption(ManifestJson);
const digest = (contents: string) => NodeCrypto.createHash("sha256").update(contents).digest("hex");
const bytes = (contents: string) => Buffer.byteLength(contents, "utf8");
const text = (value: string) =>
  value.length <= textLimit &&
  !value.includes("\0") &&
  new TextDecoder().decode(new TextEncoder().encode(value)) === value;
const invalid = (reason: DraftProposalRejectedError["reason"]) =>
  new DraftProposalRejectedError({ reason });

export type DraftTaskReviewScope = Omit<
  DraftTaskReview,
  "reviewId" | "manifestDigest" | "environmentId" | "createdAt" | "status" | "files"
>;
export type DraftTaskReviewChange = Pick<
  DraftTaskReview["files"][number],
  "relativePath" | "content"
> & { readonly expectedDigest: string };

interface ManifestRow {
  readonly reviewId: string;
  readonly environmentId: string;
  readonly runId: string;
  readonly manifestJson: string | null;
  readonly manifestDigest: string;
  readonly createdAt: string;
}

interface ChildRow {
  readonly proposalId: string;
  readonly resourceKind: string;
  readonly projectId: string | null;
  readonly cwd: string | null;
  readonly relativePath: string | null;
  readonly baseDigest: string;
  readonly content: string | null;
  readonly patchIsNull: number;
  readonly authorKind: string;
  readonly authorBotId: string | null;
  readonly authorLabel: string;
  readonly status: string;
}

/** Both paths persist the same pending file draft; grouped rows are never individually reviewable. */
export const insertPendingDraftRow = Effect.fn("DraftProposalStore.insertPendingRow")(function* (
  sql: SqlClient.SqlClient,
  input: DraftProposalSubmitInput & {
    readonly proposalId: string;
    readonly environmentId: EnvironmentId;
    readonly now: string;
    readonly taskReviewId?: string;
  },
) {
  const { resource, proposalId, environmentId, now } = input;
  yield* sql`
    INSERT INTO exodus_draft_proposals (
      proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
      base_digest, patch, content, author_kind, author_bot_id, author_label, status, claim_revision,
      created_at, updated_at, task_review_id
    ) VALUES (
      ${proposalId}, ${environmentId}, ${resource.kind},
      ${resource.kind === "workspace_file" ? resource.projectId : null},
      ${resource.kind === "workspace_file" ? resource.relativePath : null},
      ${resource.kind === "workspace_file" ? resource.cwd : null},
      ${resource.kind === "managed_document" ? resource.documentId : null},
      ${input.baseDigest}, ${input.patch ?? null}, ${input.content ?? null}, ${input.authorKind},
      ${input.authorBotId ?? null}, ${input.authorLabel}, 'pending', ${`${now}#${NodeCrypto.randomUUID()}`},
      ${now}, ${now}, ${input.taskReviewId ?? null}
    )
  `;
});

export const sameDraftTaskScope = (scope: DraftTaskReviewScope, review: DraftTaskReviewScope) =>
  scope.runId === review.runId &&
  scope.threadId === review.threadId &&
  scope.bindingId === review.bindingId &&
  scope.bindingGeneration === review.bindingGeneration &&
  scope.conversationId === review.conversationId &&
  scope.botId === review.botId &&
  scope.projectId === review.projectId &&
  scope.cwd === review.cwd &&
  scope.grantRevision === review.grantRevision &&
  scope.rootIdentity.device === review.rootIdentity.device &&
  scope.rootIdentity.inode === review.rootIdentity.inode &&
  scope.rootIdentity.birthtime === review.rootIdentity.birthtime;

const sameChanges = (changes: readonly DraftTaskReviewChange[], review: DraftTaskReview) =>
  changes.length === review.files.length &&
  changes.every((change, index) => {
    const file = review.files[index];
    return (
      file?.relativePath === change.relativePath &&
      file.baseDigest === change.expectedDigest &&
      file.content === change.content
    );
  });

const validateChanges = (changes: readonly DraftTaskReviewChange[]) =>
  changes.length > 0 &&
  changes.length <= maxFiles &&
  new Set(changes.map((file) => file.relativePath)).size === changes.length &&
  changes.every(
    (file) =>
      file.relativePath.length > 0 &&
      file.relativePath.length <= 1_024 &&
      /^[a-f0-9]{64}$/.test(file.expectedDigest) &&
      text(file.content),
  ) &&
  changes.reduce((total, file) => total + bytes(file.content), 0) <= bytesLimit;

const withinBudget = (files: DraftTaskReview["files"]) =>
  files.reduce((total, file) => total + bytes(file.baseContents) + bytes(file.content), 0) <=
  bytesLimit;

const prepareFiles = Effect.fn("DraftTaskReview.prepareFiles")(function* (
  files: WorkspaceFileSystem["Service"],
  scope: DraftTaskReviewScope,
  changes: readonly DraftTaskReviewChange[],
) {
  const prepared: Array<DraftTaskReview["files"][number]> = [];
  for (const change of changes) {
    const target = yield* files
      .containWriteTarget({
        cwd: scope.cwd,
        relativePath: change.relativePath,
      })
      .pipe(Effect.mapError(() => invalid("unsupported")));
    if (
      target.realWorkspaceRoot !== scope.cwd ||
      target.relativePath !== change.relativePath ||
      target.realTargetPath !== NodePath.resolve(scope.cwd, change.relativePath)
    )
      return yield* invalid("unsupported");
    const current = yield* files
      .readFile({
        cwd: scope.cwd,
        relativePath: target.relativePath,
      })
      .pipe(Effect.mapError(() => invalid("stale")));
    if (
      current.exists === false ||
      current.truncated ||
      !text(current.contents) ||
      current.relativePath !== target.relativePath ||
      current.digest !== change.expectedDigest ||
      digest(current.contents) !== change.expectedDigest
    )
      return yield* invalid("stale");
    if (current.contents === change.content) return yield* invalid("missing_body");
    prepared.push({
      proposalId: NodeCrypto.randomUUID(),
      relativePath: target.relativePath,
      baseDigest: change.expectedDigest,
      resultDigest: digest(change.content),
      baseContents: current.contents,
      content: change.content,
    });
    if (!withinBudget(prepared)) return yield* invalid("unsupported");
  }
  return prepared;
});

const readManifest = (row: ManifestRow) => {
  if (!row.manifestJson || digest(row.manifestJson) !== row.manifestDigest) return undefined;
  const decoded = decodeManifest(row.manifestJson);
  if (decoded._tag === "None") return undefined;
  const value = decoded.value;
  return value.reviewId === row.reviewId &&
    value.environmentId === row.environmentId &&
    value.runId === row.runId &&
    value.createdAt === row.createdAt &&
    new Set(value.files.map((file) => file.proposalId)).size === value.files.length &&
    new Set(value.files.map((file) => file.relativePath)).size === value.files.length
    ? value
    : undefined;
};

const verifyChild = (
  manifest: typeof Manifest.Type,
  entry: typeof ManifestFile.Type,
  row: ChildRow | undefined,
) =>
  row?.proposalId === entry.proposalId &&
  row.resourceKind === "workspace_file" &&
  row.projectId === manifest.projectId &&
  row.cwd === manifest.cwd &&
  row.relativePath === entry.relativePath &&
  row.baseDigest === entry.baseDigest &&
  row.authorKind === "bot" &&
  row.authorBotId === manifest.botId &&
  row.authorLabel === manifest.authorLabel &&
  row.status === "pending" &&
  row.patchIsNull === 1 &&
  row.content !== null &&
  text(row.content) &&
  text(entry.baseContents) &&
  digest(entry.baseContents) === entry.baseDigest &&
  digest(row.content) === entry.resultDigest
    ? { ...entry, content: row.content }
    : undefined;

const projectReview = Effect.fn("DraftTaskReview.projectReview")(function* (
  sql: SqlClient.SqlClient,
  row: ManifestRow,
) {
  const manifest = readManifest(row);
  if (!manifest) return undefined;
  const children = yield* sql<ChildRow>`
    SELECT proposal_id AS proposalId, resource_kind AS resourceKind,
      project_id AS projectId, cwd, relative_path AS relativePath, base_digest AS baseDigest,
      CASE WHEN length(CAST(content AS BLOB)) <= ${bytesLimit} THEN content ELSE NULL END AS content,
      (patch IS NULL) AS patchIsNull, author_kind AS authorKind,
      author_bot_id AS authorBotId, author_label AS authorLabel, status
    FROM exodus_draft_proposals
    WHERE environment_id = ${row.environmentId} AND task_review_id = ${row.reviewId}
    LIMIT ${maxFiles + 1}
  `;
  if (children.length !== manifest.files.length) return undefined;
  const files: Array<DraftTaskReview["files"][number]> = [];
  for (const entry of manifest.files) {
    const file = verifyChild(
      manifest,
      entry,
      children.find((child) => child.proposalId === entry.proposalId),
    );
    if (!file) return undefined;
    files.push(file);
  }
  if (!withinBudget(files)) return undefined;
  const review = {
    ...manifest,
    manifestDigest: row.manifestDigest,
    files,
  } satisfies DraftTaskReview;
  const receipt = yield* readDraftTaskReviewReceipt(sql, review);
  if (receipt === undefined) return undefined;
  return { ...review, receipt } satisfies DraftTaskReviewView;
});

const createReview = Effect.fn("DraftTaskReview.create")(function* (
  sql: SqlClient.SqlClient,
  fileSystem: WorkspaceFileSystem["Service"],
  environmentId: EnvironmentId,
  scope: DraftTaskReviewScope,
  changes: readonly DraftTaskReviewChange[],
) {
  const files = yield* prepareFiles(fileSystem, scope, changes);
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  const reviewId = NodeCrypto.randomUUID();
  const manifest = {
    ...scope,
    reviewId,
    environmentId,
    createdAt,
    status: "proposed" as const,
    files: files.map(({ content: _content, ...entry }) => entry),
  };
  const manifestJson = yield* encodeManifest(manifest);
  if (bytes(manifestJson) > manifestLimit) return yield* invalid("unsupported");
  const manifestDigest = digest(manifestJson);
  yield* sql`INSERT INTO exodus_file_task_reviews
    (review_id, environment_id, origin_run_id, manifest_json, manifest_digest, created_at)
    VALUES (${reviewId}, ${environmentId}, ${scope.runId}, ${manifestJson}, ${manifestDigest}, ${createdAt})`;
  for (const file of files) {
    yield* insertPendingDraftRow(sql, {
      resource: {
        kind: "workspace_file",
        projectId: scope.projectId,
        cwd: scope.cwd,
        relativePath: file.relativePath,
      },
      proposalId: file.proposalId,
      environmentId,
      now: createdAt,
      taskReviewId: reviewId,
      baseDigest: file.baseDigest,
      content: file.content,
      authorKind: "bot",
      authorBotId: scope.botId,
      authorLabel: scope.authorLabel,
    });
  }
  return { ...manifest, manifestDigest, files } satisfies DraftTaskReview;
});

export const makeDraftTaskReviews = (
  sql: SqlClient.SqlClient,
  files: WorkspaceFileSystem["Service"],
  environmentId: EnvironmentId,
) => {
  const columns = sql`review_id AS reviewId, environment_id AS environmentId, origin_run_id AS runId,
    CASE WHEN length(CAST(manifest_json AS BLOB)) <= ${manifestLimit} THEN manifest_json ELSE NULL END AS manifestJson,
    manifest_digest AS manifestDigest, created_at AS createdAt`;
  const readByIdInTx = Effect.fn("DraftTaskReview.readByIdInTx")(function* (reviewId: string) {
    const [row] = yield* sql<ManifestRow>`SELECT ${columns}
      FROM exodus_file_task_reviews WHERE environment_id = ${environmentId} AND review_id = ${reviewId}`;
    return row === undefined ? undefined : yield* projectReview(sql, row);
  });

  // Only at Host startup under lifetime ownership. This settles recorded
  // outcomes; it neither authorizes nor retries a file write.
  const settleInterrupted = Effect.fn("DraftTaskReview.settleInterrupted")(function* (
    reviewId: string,
  ) {
    const review = yield* readByIdInTx(reviewId);
    const receipt = review?.receipt;
    if (!review || !receipt || receipt.state !== "processing" || receipt.decision !== "apply")
      return false;
    const progress = interruptedDraftTaskReviewProgress(
      receipt,
      DateTime.formatIso(yield* DateTime.now),
    );
    const outcomesJson = yield* encodeOutcomes(progress.outcomes);
    const rows = yield* sql`
      UPDATE exodus_file_task_review_decisions
      SET state = 'settled', progress_version = progress_version + 1,
        outcomes_json = ${outcomesJson}, stop_reason = ${progress.stopReason},
        updated_at = ${progress.updatedAt}
      WHERE review_id = ${review.reviewId} AND request_id = ${receipt.requestId}
        AND manifest_digest = ${review.manifestDigest} AND decision = 'apply'
        AND state = 'processing' AND progress_version = ${receipt.progressVersion}
        AND EXISTS (SELECT 1 FROM exodus_file_task_reviews AS task
          WHERE task.review_id = ${review.reviewId} AND task.environment_id = ${environmentId})
      RETURNING review_id
    `;
    if (rows.length !== 1) return yield* invalid("write_failed");
    const settled = yield* readDraftTaskReviewReceipt(sql, review);
    if (
      !settled ||
      settled.state !== "settled" ||
      settled.progressVersion !== receipt.progressVersion + 1
    )
      return yield* invalid("write_failed");
    return true;
  }, sql.withTransaction);

  const recoverInterruptedOnOwnedStartup = Effect.fn("DraftTaskReview.recoverOwnedStartup")(
    function* () {
      let after: string | null = null;
      let settled = 0;
      let unreadable = 0;
      while (true) {
        const rows: readonly { reviewId: string }[] = yield* sql<{ reviewId: string }>`
        SELECT task.review_id AS reviewId FROM exodus_file_task_reviews AS task
        JOIN exodus_file_task_review_decisions AS decision ON decision.review_id = task.review_id
        WHERE task.environment_id = ${environmentId} AND decision.state = 'processing'
          AND (${after} IS NULL OR task.review_id > ${after})
        ORDER BY task.review_id LIMIT 64
      `;
        if (rows.length === 0) break;
        for (const row of rows) {
          if (yield* settleInterrupted(row.reviewId)) settled += 1;
          else unreadable += 1;
          after = row.reviewId;
        }
      }
      if (settled > 0)
        yield* Effect.logInfo("Settled interrupted file-task review receipts", { count: settled });
      if (unreadable > 0)
        yield* Effect.logWarning("Could not validate interrupted file-task review receipts", {
          count: unreadable,
        });
    },
  );
  return {
    // Caller owns the same transaction that authenticates this live Main task.
    submitInTx: Effect.fn("DraftTaskReview.submitInTx")(function* (
      scope: DraftTaskReviewScope,
      changes: readonly DraftTaskReviewChange[],
    ) {
      if (!validateChanges(changes)) return yield* invalid("unsupported");
      const [existing] = yield* sql<ManifestRow>`SELECT ${columns}
        FROM exodus_file_task_reviews WHERE environment_id = ${environmentId}
          AND origin_run_id = ${scope.runId}`;
      if (existing) {
        const review = yield* projectReview(sql, existing);
        if (
          !review ||
          review.receipt !== null ||
          !sameDraftTaskScope(scope, review) ||
          !sameChanges(changes, review)
        )
          return yield* invalid("not_pending");
        const { receipt: _receipt, ...proposed } = review;
        return { review: proposed, reused: true };
      }
      return {
        review: yield* createReview(sql, files, environmentId, scope, changes),
        reused: false,
      };
    }),
    readById: Effect.fn("DraftTaskReview.readById")(readByIdInTx, sql.withTransaction),
    recoverInterruptedOnOwnedStartup,
    loadRecent: Effect.fn("DraftTaskReview.loadRecent")(function* () {
      const [count] = yield* sql<{ count: number }>`SELECT COUNT(*) AS count
        FROM exodus_file_task_reviews WHERE environment_id = ${environmentId}`;
      if (!count?.count) return {};
      const rows = yield* sql<ManifestRow>`SELECT ${columns}
        FROM exodus_file_task_reviews WHERE environment_id = ${environmentId}
        ORDER BY created_at DESC, review_id DESC LIMIT ${recentLimit}`;
      const taskReviews: DraftTaskReviewView[] = [];
      for (const row of rows) {
        const review = yield* projectReview(sql, row);
        if (review) taskReviews.push(review);
      }
      return { taskReviews, taskReviewOmittedCount: Math.max(0, count.count - taskReviews.length) };
    }, sql.withTransaction),
  };
};
