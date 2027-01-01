import {
  DraftProposalRejectedError,
  DraftTaskReviewDecisionInput,
  DraftTaskReviewReceipt,
  type DraftTaskReviewView,
} from "@exodus/contracts/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { VerifiedHumanPrincipal } from "../../../access/session/HumanPrincipal.ts";
import { ServerEnvironment } from "../../../platform/identity/ServerEnvironmentTag.ts";
import { WorkspaceFileConflictError } from "../../../workspace/files/fs/fileContentRevision.ts";
import { WorkspaceFileSystem } from "../../../workspace/files/fs/WorkspaceFileSystem.ts";
import { DraftProposalStore } from "../../../workspace/files/leases/draftProposalStore.ts";
import {
  canDecideDraftTaskReview,
  prepareTaskReviewTargets,
  taskReviewHumanIsLive,
  taskReviewRootMatches,
  taskReviewScopeIsLive,
  taskReviewWriterBusy,
} from "./draftTaskReviewScope.ts";
import { ResourceWriterLease } from "../../../workspace/files/leases/resourceWriterLease.ts";

type Progress = Pick<DraftTaskReviewReceipt, "state" | "stopReason" | "outcomes" | "updatedAt">;
type Outcome = DraftTaskReviewReceipt["outcomes"][number];
type StopReason = NonNullable<DraftTaskReviewReceipt["stopReason"]>;
type ApplyTarget = NonNullable<Effect.Success<ReturnType<typeof prepareTaskReviewTargets>>>[number];

interface DecisionContext {
  readonly sql: SqlClient.SqlClient;
  readonly drafts: DraftProposalStore["Service"];
  readonly files: WorkspaceFileSystem["Service"];
  readonly leases: ResourceWriterLease["Service"];
  readonly input: DraftTaskReviewDecisionInput;
  readonly principal: VerifiedHumanPrincipal;
  readonly environmentId: EnvironmentId;
}

const deny = (reason: DraftProposalRejectedError["reason"] = "not_pending") =>
  new DraftProposalRejectedError({ reason });
const decodeDecision = Schema.decodeUnknownEffect(DraftTaskReviewDecisionInput, {
  onExcessProperty: "error",
});
const encodeOutcomes = Schema.encodeEffect(
  Schema.fromJsonString(DraftTaskReviewReceipt.fields.outcomes),
);
const isRejected = Schema.is(DraftProposalRejectedError);
const isWorkspaceFileConflict = Schema.is(WorkspaceFileConflictError);
const mapError = (cause: unknown) => (isRejected(cause) ? cause : deny("write_failed"));

const timeAtOrAfter = Effect.fn("DraftTaskReview.time")(function* (earliest: string) {
  const now = DateTime.formatIso(yield* DateTime.now);
  return Date.parse(now) < Date.parse(earliest) ? earliest : now;
});

const publish = (ctx: DecisionContext) =>
  ctx.drafts.publishTaskReviewSnapshot().pipe(Effect.ignore);

const actorMatches = Effect.fn("DraftTaskReview.actorMatches")(function* (ctx: DecisionContext) {
  const [row] = yield* ctx.sql`
    SELECT 1 FROM exodus_file_task_review_decisions WHERE review_id = ${ctx.input.reviewId}
      AND request_id = ${ctx.input.requestId} AND manifest_digest = ${ctx.input.manifestDigest}
      AND decision = ${ctx.input.decision} AND human_session_id = ${ctx.principal.sessionId}
      AND human_subject = ${ctx.principal.subject}
  `;
  return row !== undefined;
});

const readMatching = Effect.fn("DraftTaskReview.readMatching")(function* (ctx: DecisionContext) {
  const review = yield* ctx.drafts.readTaskReview(ctx.input.reviewId);
  if (
    review.environmentId !== ctx.environmentId ||
    review.manifestDigest !== ctx.input.manifestDigest
  )
    return yield* deny("stale");
  if (review.receipt !== null && !(yield* actorMatches(ctx))) return yield* deny();
  return review;
});

const claimDecision = Effect.fn("DraftTaskReview.claim")(function* (ctx: DecisionContext) {
  return yield* ctx.sql.withTransaction(
    Effect.gen(function* () {
      if (!(yield* taskReviewHumanIsLive(ctx.principal))) return yield* deny("unsupported");
      const review = yield* readMatching(ctx);
      if (review.receipt !== null) return { review, receipt: review.receipt, fresh: false };
      const now = yield* timeAtOrAfter(review.createdAt);
      const outcomes: Outcome[] = review.files.map((file) => ({
        proposalId: file.proposalId,
        status: "not_attempted",
      }));
      const outcomesJson = yield* encodeOutcomes(outcomes);
      yield* ctx.sql`
      INSERT INTO exodus_file_task_review_decisions
        (review_id,request_id,manifest_digest,decision,human_session_id,human_subject,
          decided_at,state,progress_version,outcomes_json,stop_reason,updated_at)
      VALUES (${review.reviewId},${ctx.input.requestId},${review.manifestDigest},${ctx.input.decision},
        ${ctx.principal.sessionId},${ctx.principal.subject},${now},
        ${ctx.input.decision === "reject" ? "settled" : "processing"},1,
        ${outcomesJson},NULL,${now})
    `;
      const stored = yield* readMatching(ctx);
      if (!stored.receipt) return yield* deny("write_failed");
      return { review: stored, receipt: stored.receipt, fresh: true };
    }),
  );
});

const updateProgress = Effect.fn("DraftTaskReview.updateProgress")(function* (
  ctx: DecisionContext,
  before: DraftTaskReviewReceipt,
  progress: Progress,
) {
  const updated = yield* ctx.sql.withTransaction(
    Effect.gen(function* () {
      const outcomesJson = yield* encodeOutcomes(progress.outcomes);
      const rows = yield* ctx.sql`
      UPDATE exodus_file_task_review_decisions SET state=${progress.state},
        progress_version=progress_version+1, outcomes_json=${outcomesJson},
        stop_reason=${progress.stopReason}, updated_at=${progress.updatedAt}
      WHERE review_id=${before.reviewId} AND request_id=${ctx.input.requestId}
        AND manifest_digest=${ctx.input.manifestDigest} AND decision='apply'
        AND human_session_id=${ctx.principal.sessionId} AND human_subject=${ctx.principal.subject}
        AND state='processing' AND progress_version=${before.progressVersion}
      RETURNING review_id
    `;
      if (rows.length !== 1) return yield* deny();
      const review = yield* readMatching(ctx);
      if (!review.receipt || review.receipt.progressVersion !== before.progressVersion + 1)
        return yield* deny("write_failed");
      return review.receipt;
    }),
  );
  yield* publish(ctx);
  return updated;
});

const stop = Effect.fn("DraftTaskReview.stop")(function* (
  ctx: DecisionContext,
  receipt: DraftTaskReviewReceipt,
  stopReason: StopReason,
) {
  return yield* updateProgress(ctx, receipt, {
    state: "settled",
    stopReason,
    outcomes: receipt.outcomes,
    updatedAt: yield* timeAtOrAfter(receipt.updatedAt),
  });
});

const recoverInterrupted = Effect.fn("DraftTaskReview.recoverInterrupted")(function* (
  ctx: DecisionContext,
  receipt: DraftTaskReviewReceipt,
) {
  if (receipt.state !== "processing") return receipt;
  const now = yield* timeAtOrAfter(receipt.updatedAt);
  // Never infer a physical write from the current contents. An unconfirmed
  // applying outcome remains unknown, and all later files remain untouched.
  const outcomes: Outcome[] = receipt.outcomes.map((outcome) =>
    outcome.status === "applying"
      ? { ...outcome, status: "unknown", finishedAt: now, reason: "interrupted" }
      : outcome,
  );
  return yield* updateProgress(ctx, receipt, {
    state: "settled",
    stopReason: outcomes.every((outcome) => outcome.status === "applied") ? null : "interrupted",
    outcomes,
    updatedAt: now,
  });
});

const isScopeLive = Effect.fn("DraftTaskReview.isScopeLive")(
  function* (ctx: DecisionContext, review: DraftTaskReviewView) {
    return (yield* taskReviewHumanIsLive(ctx.principal)) && (yield* taskReviewScopeIsLive(review));
  },
  Effect.orElseSucceed(() => false),
);

const replaceOutcome = (
  outcomes: readonly Outcome[],
  index: number,
  outcome: Outcome,
): readonly Outcome[] => outcomes.map((current, i) => (i === index ? outcome : current));

const applyCheckedFile = Effect.fn("DraftTaskReview.applyCheckedFile")(function* (
  ctx: DecisionContext,
  review: DraftTaskReviewView,
  target: ApplyTarget,
  index: number,
  receipt: DraftTaskReviewReceipt,
) {
  const now = yield* timeAtOrAfter(receipt.updatedAt);
  const started = {
    proposalId: target.file.proposalId,
    status: "applying",
    attemptedAt: now,
  } as const;
  const applying = yield* updateProgress(ctx, receipt, {
    state: "processing",
    stopReason: null,
    outcomes: replaceOutcome(receipt.outcomes, index, started),
    updatedAt: now,
  });
  // This exact check runs in the existing writer's SQLite transaction, after
  // its path lock is acquired. No authorization is carried across the wait.
  let blocked: "busy" | "scope_changed" | undefined;
  const authorizeInTx = Effect.gen(function* () {
    const current = yield* readMatching(ctx).pipe(Effect.option);
    if (
      current._tag === "None" ||
      current.value.receipt?.state !== "processing" ||
      current.value.receipt.progressVersion !== applying.progressVersion ||
      current.value.receipt.outcomes[index]?.status !== "applying" ||
      current.value.receipt.outcomes[index]?.proposalId !== target.file.proposalId ||
      !(yield* isScopeLive(ctx, review))
    ) {
      blocked = "scope_changed";
      return false;
    }
    if (taskReviewWriterBusy(review, ctx.leases)) {
      blocked = "busy";
      return false;
    }
    return true;
  });
  const result = yield* ctx.files
    .writeFile(
      {
        cwd: review.cwd,
        relativePath: target.file.relativePath,
        contents: target.file.content,
        expectedDigest: target.file.baseDigest,
        origin: "managed",
      },
      undefined,
      {
        rootIdentity: { ...review.rootIdentity, realPath: review.cwd },
        targetIdentity: target.targetIdentity,
        baseDigest: target.file.baseDigest,
        resultDigest: target.file.resultDigest,
        authority: { sql: ctx.sql, authorizeInTx },
      },
    )
    .pipe(Effect.result);
  const finishedAt = yield* timeAtOrAfter(applying.updatedAt);
  let outcome: Outcome;
  let stopReason: DraftTaskReviewReceipt["stopReason"];
  if (
    Result.isSuccess(result) &&
    result.success.digest === target.file.resultDigest &&
    result.success.mtimeNs !== undefined &&
    result.success.byteSize === new TextEncoder().encode(target.file.content).byteLength
  ) {
    const { digest, mtimeNs, byteSize } = result.success;
    outcome = {
      ...started,
      status: "applied",
      finishedAt,
      writtenRevision: { digest, mtimeNs, byteSize },
    };
    stopReason = null;
  } else if (Result.isFailure(result) && blocked !== undefined) {
    // The internal guard explicitly denied before any physical file effect.
    outcome = { proposalId: target.file.proposalId, status: "not_attempted" };
    stopReason = blocked;
  } else if (Result.isFailure(result) && isWorkspaceFileConflict(result.failure)) {
    outcome = { ...started, status: "conflict", finishedAt, reason: "write_conflict" };
    stopReason = "write_conflict";
  } else {
    // A generic writer failure or unverifiable result does not establish that
    // no bytes were written. Do not retry or attribute success to matching disk.
    outcome = { ...started, status: "unknown", finishedAt, reason: "unknown" };
    stopReason = "unknown";
  }
  return yield* updateProgress(ctx, applying, {
    state: stopReason !== null || index === review.files.length - 1 ? "settled" : "processing",
    stopReason,
    outcomes: replaceOutcome(applying.outcomes, index, outcome),
    updatedAt: finishedAt,
  });
});

const applyManifest = Effect.fn("DraftTaskReview.applyManifest")(function* (
  ctx: DecisionContext,
  review: DraftTaskReviewView,
  initial: DraftTaskReviewReceipt,
) {
  const scoped = yield* ctx.sql.withTransaction(isScopeLive(ctx, review));
  if (!scoped) return yield* stop(ctx, initial, "preflight_denied");
  if (taskReviewWriterBusy(review, ctx.leases)) return yield* stop(ctx, initial, "busy");
  const targets = yield* prepareTaskReviewTargets(review).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (!targets) return yield* stop(ctx, initial, "preflight_stale");
  let receipt = initial;
  // All exact baselines and physical identities have been checked before
  // this loop. Each writer independently rechecks current authority/baseline.
  for (let index = 0; index < targets.length; index += 1) {
    if (
      !(yield* ctx.sql.withTransaction(isScopeLive(ctx, review))) ||
      !(yield* taskReviewRootMatches(review).pipe(Effect.orElseSucceed(() => false)))
    )
      return yield* stop(ctx, receipt, "scope_changed");
    if (taskReviewWriterBusy(review, ctx.leases)) return yield* stop(ctx, receipt, "busy");
    const target = targets[index];
    if (!target) return yield* stop(ctx, receipt, "interrupted");
    receipt = yield* applyCheckedFile(ctx, review, target, index, receipt);
    if (receipt.state === "settled") return receipt;
  }
  return receipt;
});

// The production Host holds its existing database ownership lock for its
// entire lifetime. Only this foreground entry may claim a group; a repeated
// decision never restarts it. No background execution or resumption.
const active = new Set<string>();

export const decideDraftTaskReview = Effect.fn("DraftTaskReview.decide")(
  function* (input: DraftTaskReviewDecisionInput, principal: VerifiedHumanPrincipal) {
    const decoded = yield* decodeDecision(input).pipe(Effect.mapError(() => deny("unsupported")));
    if (!canDecideDraftTaskReview(principal)) return yield* deny("unsupported");
    const sql = yield* SqlClient.SqlClient;
    const drafts = yield* DraftProposalStore;
    const files = yield* WorkspaceFileSystem;
    const leases = yield* ResourceWriterLease;
    const environment = yield* ServerEnvironment;
    const environmentId = yield* environment.getEnvironmentId;
    const ctx: DecisionContext = {
      sql,
      drafts,
      files,
      leases,
      principal,
      environmentId,
      input: decoded,
    };
    const key = environmentId + ":" + decoded.reviewId;
    if (active.has(key)) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          if (!(yield* taskReviewHumanIsLive(principal))) return yield* deny("unsupported");
          const review = yield* readMatching(ctx);
          if (!review.receipt) return yield* deny();
          return review.receipt;
        }),
      );
    }
    active.add(key);
    let ownsClaim = false;
    return yield* Effect.gen(function* () {
      const claimed = yield* claimDecision(ctx);
      ownsClaim = true;
      if (!claimed.fresh) return yield* recoverInterrupted(ctx, claimed.receipt);
      yield* publish(ctx);
      if (claimed.receipt.decision === "reject") return claimed.receipt;
      return yield* applyManifest(ctx, claimed.review, claimed.receipt);
    }).pipe(
      // The exact existing claim may need a truthful interruption receipt if
      // the client disconnects. This finalizer never invokes a file writer.
      Effect.ensuring(
        Effect.gen(function* () {
          if (!ownsClaim) return;
          const review = yield* readMatching(ctx);
          if (review.receipt?.state === "processing")
            yield* recoverInterrupted(ctx, review.receipt);
        }).pipe(
          Effect.ignore,
          Effect.ensuring(
            Effect.sync(() => {
              active.delete(key);
            }),
          ),
        ),
      ),
      Effect.mapError(mapError),
    );
  },
  (effect) => effect.pipe(Effect.mapError(mapError)),
);
