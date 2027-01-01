import { type DraftTaskReview, DraftTaskReviewReceipt } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const decodeOutcomes = Schema.decodeUnknownOption(
  Schema.fromJsonString(DraftTaskReviewReceipt.fields.outcomes),
  { onExcessProperty: "error" },
);
const decodeReceipt = Schema.decodeUnknownOption(DraftTaskReviewReceipt, {
  onExcessProperty: "error",
});

const matchesFiles = (review: DraftTaskReview, receipt: DraftTaskReviewReceipt) => {
  const decided = Date.parse(receipt.decidedAt);
  const updated = Date.parse(receipt.updatedAt);
  return (
    receipt.reviewId === review.reviewId &&
    receipt.manifestDigest === review.manifestDigest &&
    Date.parse(review.createdAt) <= decided &&
    decided <= updated &&
    receipt.outcomes.length === review.files.length &&
    receipt.outcomes.every((outcome, index) => {
      const file = review.files[index];
      if (!file || file.proposalId !== outcome.proposalId) return false;
      if (outcome.status === "not_attempted") return true;
      const attempted = Date.parse(outcome.attemptedAt);
      if (!(decided <= attempted && attempted <= updated)) return false;
      if (outcome.status === "applying") return true;
      const finished = Date.parse(outcome.finishedAt);
      if (!(attempted <= finished && finished <= updated)) return false;
      return (
        outcome.status !== "applied" ||
        (outcome.writtenRevision.digest === file.resultDigest &&
          outcome.writtenRevision.byteSize === new TextEncoder().encode(file.content).byteLength)
      );
    })
  );
};

const matchesState = (receipt: DraftTaskReviewReceipt) => {
  const statuses = receipt.outcomes.map((outcome) => outcome.status);
  const untouched = (status: (typeof statuses)[number]) => status === "not_attempted";
  const first = statuses.findIndex((status) => status !== "applied");
  const rest = first === -1 ? [] : statuses.slice(first);
  if (receipt.decision === "reject")
    return receipt.state === "settled" && receipt.stopReason === null && statuses.every(untouched);
  if (receipt.state === "processing")
    return (
      receipt.stopReason === null &&
      (rest[0] === "applying" ? rest.slice(1) : rest).every(untouched)
    );
  if (receipt.stopReason === null) return rest.length === 0;
  if (rest.length === 0) return false;
  if (receipt.stopReason === "preflight_stale" || receipt.stopReason === "preflight_denied")
    return statuses.every(untouched);
  if (!rest.slice(1).every(untouched)) return false;
  switch (rest[0]) {
    case "not_attempted":
      return ["busy", "scope_changed", "interrupted", "cancelled"].includes(receipt.stopReason);
    case "conflict":
      return receipt.stopReason === "write_conflict";
    case "failed":
      return receipt.stopReason === "write_failed";
    case "unknown":
      return ["unknown", "interrupted", "cancelled", "scope_changed", "write_failed"].includes(
        receipt.stopReason,
      );
    default:
      return false;
  }
};

interface ReceiptRow {
  readonly reviewId: string;
  readonly requestId: string;
  readonly manifestDigest: string;
  readonly decision: string;
  readonly state: string;
  readonly progressVersion: number;
  readonly outcomesJson: string | null;
  readonly stopReason: string | null;
  readonly decidedAt: string;
  readonly updatedAt: string;
}

/** null is genuinely undecided; undefined is an inconsistent or unreadable receipt. */
export const readDraftTaskReviewReceipt = Effect.fn("DraftTaskReview.readReceipt")(function* (
  sql: SqlClient.SqlClient,
  review: DraftTaskReview,
) {
  const [row] = yield* sql<ReceiptRow>`SELECT decision.review_id AS reviewId,
    decision.request_id AS requestId, decision.manifest_digest AS manifestDigest,
    decision.decision, decision.state, decision.progress_version AS progressVersion,
    CASE WHEN length(CAST(decision.outcomes_json AS BLOB)) <= 16384 THEN decision.outcomes_json ELSE NULL END AS outcomesJson,
    decision.stop_reason AS stopReason, decision.decided_at AS decidedAt, decision.updated_at AS updatedAt
    FROM exodus_file_task_review_decisions AS decision
    JOIN exodus_file_task_reviews AS review ON review.review_id = decision.review_id
    WHERE review.environment_id = ${review.environmentId} AND review.review_id = ${review.reviewId}`;
  if (!row) return null;
  const { outcomesJson, ...fields } = row;
  if (outcomesJson === null) return undefined;
  const outcomes = decodeOutcomes(outcomesJson);
  if (outcomes._tag === "None") return undefined;
  const decoded = decodeReceipt({ ...fields, outcomes: outcomes.value });
  if (
    decoded._tag === "None" ||
    decoded.value.requestId !== row.requestId ||
    !matchesFiles(review, decoded.value) ||
    !matchesState(decoded.value)
  )
    return undefined;
  return decoded.value;
});

/** Settle an interrupted operation from its existing receipt, never from current file contents. */
export const interruptedDraftTaskReviewProgress = (
  receipt: DraftTaskReviewReceipt,
  now: string,
): Pick<DraftTaskReviewReceipt, "state" | "stopReason" | "outcomes" | "updatedAt"> => {
  const updatedAt = Date.parse(now) < Date.parse(receipt.updatedAt) ? receipt.updatedAt : now;
  const outcomes: DraftTaskReviewReceipt["outcomes"] = receipt.outcomes.map((outcome) =>
    outcome.status === "applying"
      ? { ...outcome, status: "unknown", finishedAt: updatedAt, reason: "interrupted" }
      : outcome,
  );
  return {
    state: "settled",
    stopReason: outcomes.every((outcome) => outcome.status === "applied") ? null : "interrupted",
    outcomes,
    updatedAt,
  };
};
