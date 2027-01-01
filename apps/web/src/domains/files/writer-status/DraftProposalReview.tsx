import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { DraftProposal, DraftTaskReviewView } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { CaretDown, CaretRight } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { buildUnifiedTextPatch } from "~/ui/code/unifiedTextPatch";
import { countPatchStats } from "./fileEditHighlights";
import { WriterDiffStats } from "./WriterDiffStats";

import "./writer-status.css";

function normalizeDraftPath(rawPath: string): string {
  return rawPath
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\/{2,}/g, "/");
}

export function selectDraftForFile(
  proposals: readonly DraftProposal[] | null | undefined,
  projectId: ProjectId | null,
  relativePath: string | null,
): DraftProposal | null {
  if (!proposals || projectId === null || relativePath === null || relativePath.length === 0) {
    return null;
  }
  const path = normalizeDraftPath(relativePath);
  const matches = proposals.filter((proposal) => {
    if (proposal.resource.kind !== "workspace_file") return false;
    return (
      proposal.resource.projectId === projectId &&
      normalizeDraftPath(proposal.resource.relativePath) === path &&
      (proposal.status === "pending" ||
        proposal.status === "stale" ||
        proposal.status === "applying")
    );
  });
  matches.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return matches[0] ?? null;
}

export function DraftProposalReviewBar(props: {
  readonly proposal: Pick<
    DraftProposal,
    "resource" | "baseDigest" | "patch" | "content" | "authorLabel" | "status"
  >;
  readonly baselineDigest?: string | null;
  /** Mounts supply only complete, comparable workspace text. */
  readonly comparableBaselineContents?: string | null;
  readonly onApply?: (() => void) | undefined;
  readonly onReject?: (() => void) | undefined;
  readonly onAdjust?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [patchExpanded, setPatchExpanded] = useState(true);
  const { proposal } = props;
  const digestMismatch =
    props.baselineDigest != null &&
    props.baselineDigest.length > 0 &&
    props.baselineDigest !== proposal.baseDigest;
  const stale = proposal.status === "stale" || digestMismatch;
  const applying = proposal.status === "applying";
  const patch =
    proposal.patch ??
    (!stale &&
    proposal.content !== undefined &&
    proposal.resource.kind === "workspace_file" &&
    props.comparableBaselineContents != null
      ? buildUnifiedTextPatch(
          proposal.resource.relativePath,
          props.comparableBaselineContents,
          proposal.content,
        )
      : "");
  const stats = patch ? countPatchStats(patch) : null;
  const collapsible = stats !== null && stats.lineCount > 8;

  return (
    <section data-slot="draft-proposal-review" data-status={stale ? "stale" : proposal.status}>
      <div data-slot="draft-proposal-header">
        <p data-slot="draft-proposal-summary" role={stale ? "alert" : "status"}>
          {stale ? (
            <T>This draft is based on a file revision that has changed.</T>
          ) : applying ? (
            <T>Applying this draft…</T>
          ) : (
            gt("{author} proposed a change to this file", { author: proposal.authorLabel })
          )}
        </p>
        {stats && <WriterDiffStats added={stats.added} removed={stats.removed} />}
        {collapsible && (
          <Button
            variant="ghost"
            size="micro"
            aria-expanded={patchExpanded}
            onClick={() => setPatchExpanded((open) => !open)}
          >
            {patchExpanded ? (
              <CaretDown size={12} aria-hidden="true" />
            ) : (
              <CaretRight size={12} aria-hidden="true" />
            )}
            {patchExpanded ? <T>Close</T> : <T>View diff</T>}
          </Button>
        )}
        {!applying && (
          <div data-slot="draft-proposal-actions">
            {props.onApply && !stale ? (
              <Button variant="default" size="xs" onClick={props.onApply}>
                <T>Accept</T>
              </Button>
            ) : null}
            {props.onAdjust && proposal.content != null && !stale ? (
              <Button variant="secondary" size="xs" onClick={props.onAdjust}>
                <T>Adjust and save</T>
              </Button>
            ) : null}
            {props.onReject ? (
              <Button variant="ghost" size="xs" onClick={props.onReject}>
                <T>Reject</T>
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {patch ? (
        patchExpanded ? (
          <pre data-slot="draft-proposal-patch">{patch}</pre>
        ) : null
      ) : proposal.content != null ? (
        <>
          <p data-slot="draft-proposal-body">
            <T>The proposal replaces the file contents.</T>
          </p>
          <pre data-slot="draft-proposal-patch">{proposal.content}</pre>
        </>
      ) : null}
    </section>
  );
}

/** Only an exact authoritative view of the proposal originating in this timeline may render. */
export function matchTimelineTaskDraftReview(
  review: DraftTaskReviewView | null,
  environmentId: EnvironmentId,
  row: Pick<
    TimelineWindowItem,
    "conversationId" | "bindingId" | "bindingGeneration" | "threadId" | "runId" | "projectId"
  >,
  ref: Pick<DraftTaskReviewView, "reviewId" | "manifestDigest">,
): DraftTaskReviewView | null {
  return review &&
    review.environmentId === environmentId &&
    review.reviewId === ref.reviewId &&
    review.manifestDigest === ref.manifestDigest &&
    review.conversationId === row.conversationId &&
    review.bindingId === row.bindingId &&
    review.bindingGeneration === row.bindingGeneration &&
    review.threadId === row.threadId &&
    review.runId === row.runId &&
    review.projectId === row.projectId
    ? review
    : null;
}

export function TaskDraftProposalReview({
  review,
  decision,
  refresh,
}: {
  readonly review: DraftTaskReviewView;
  readonly refresh?: { readonly pending: boolean; readonly onRefresh: () => void } | undefined;
  readonly decision?:
    | {
        readonly pending: boolean;
        readonly uncertain: boolean;
        readonly onApply: () => void;
        readonly onReject: () => void;
        readonly onRefresh: () => void;
      }
    | undefined;
}) {
  const gt = useGT();
  const receipt = review.receipt;
  const matches =
    receipt !== null &&
    receipt.reviewId === review.reviewId &&
    receipt.manifestDigest === review.manifestDigest &&
    receipt.outcomes.length === review.files.length &&
    receipt.outcomes.every(
      (outcome, index) =>
        outcome.proposalId === review.files[index]?.proposalId &&
        (outcome.status !== "applied" ||
          outcome.writtenRevision.digest === review.files[index]?.resultDigest) &&
        (receipt.state !== "settled" || outcome.status !== "applying") &&
        (receipt.decision !== "reject" || outcome.status === "not_attempted"),
    );
  const actual = matches ? receipt : null;
  const applied = actual?.outcomes.filter((outcome) => outcome.status === "applied").length ?? 0;
  const statusLabel =
    receipt === null
      ? decision
        ? decision.uncertain
          ? gt("Review decision not yet confirmed.")
          : gt("Review the exact proposed changes before applying.")
        : gt("Preview only. Applying changes is unavailable here.")
      : actual === null
        ? gt("Review outcome unavailable.")
        : actual.state === "processing"
          ? gt("Review decision is processing…")
          : actual.decision === "reject"
            ? gt("Proposal declined. No files were changed by this review.")
            : applied === review.files.length
              ? gt("All proposed changes were applied.")
              : applied > 0
                ? gt("Only some file changes were applied.")
                : gt("No file changes were confirmed by this review.");
  const reason = actual?.stopReason;
  const reasonLabel =
    reason === "preflight_stale"
      ? gt("A file baseline changed before application.")
      : reason === "preflight_denied" || reason === "scope_changed"
        ? gt("Project scope changed or could not be authorized.")
        : reason === "busy"
          ? gt("Another file operation was in progress.")
          : reason === "write_conflict"
            ? gt("A file changed during application.")
            : reason === "write_failed"
              ? gt("A file write failed.")
              : reason === "interrupted" || reason === "cancelled"
                ? gt("The application was interrupted.")
                : reason === "unknown"
                  ? gt("The application result is unconfirmed.")
                  : null;
  const outcomeLabel = (
    status: NonNullable<DraftTaskReviewView["receipt"]>["outcomes"][number]["status"],
  ) => {
    switch (status) {
      case "not_attempted":
        return gt("Not attempted");
      case "applying":
        return gt("Applying");
      case "applied":
        return gt("Applied");
      case "conflict":
        return gt("Conflict");
      case "failed":
        return gt("Failed");
      case "unknown":
        return gt("Outcome unconfirmed");
    }
  };
  return (
    <section
      className="grid min-w-0 gap-2"
      aria-label={gt("Review task file changes")}
      aria-busy={refresh?.pending || undefined}
    >
      <header>
        <strong>{gt("Review task file changes")}</strong>
        <p data-slot="draft-proposal-body">{review.authorLabel}</p>
        <bdi dir="ltr" className="break-all" data-slot="draft-proposal-body">
          {review.cwd}
        </bdi>
        <p role="status" data-slot="draft-proposal-body">
          {statusLabel}
        </p>
        {refresh?.pending && (
          <p role="status" data-slot="draft-proposal-body">
            <T>Refreshing review…</T>
          </p>
        )}
        {reasonLabel && <p data-slot="draft-proposal-body">{reasonLabel}</p>}
      </header>
      {review.files.map((file, index) => (
        <div key={file.proposalId} className="min-w-0">
          <bdi dir="ltr" className="break-all">
            {file.relativePath}
          </bdi>
          {actual && actual.outcomes[index] && (
            <p role="status">{outcomeLabel(actual.outcomes[index]!.status)}</p>
          )}
          <DraftProposalReviewBar
            proposal={{
              resource: {
                kind: "workspace_file",
                projectId: review.projectId,
                cwd: review.cwd,
                relativePath: file.relativePath,
              },
              baseDigest: file.baseDigest,
              content: file.content,
              authorLabel: review.authorLabel,
              status: "pending",
            }}
            baselineDigest={file.baseDigest}
            comparableBaselineContents={file.baseContents}
          />
        </div>
      ))}
      {actual?.state === "processing" && refresh && (
        <div data-slot="draft-proposal-actions">
          <Button
            variant="secondary"
            size="xs"
            disabled={refresh.pending}
            onClick={refresh.onRefresh}
          >
            <T>Refresh review</T>
          </Button>
        </div>
      )}
      {receipt === null && decision && (
        <div data-slot="draft-proposal-actions">
          {decision.uncertain ? (
            <Button
              variant="secondary"
              size="xs"
              disabled={decision.pending}
              onClick={decision.onRefresh}
            >
              <T>Refresh review</T>
            </Button>
          ) : (
            <>
              <Button
                variant="default"
                size="xs"
                disabled={decision.pending}
                onClick={decision.onApply}
              >
                <T>Apply changes</T>
              </Button>
              <Button
                variant="ghost"
                size="xs"
                disabled={decision.pending}
                onClick={decision.onReject}
              >
                <T>Don't apply</T>
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
