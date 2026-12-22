import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { DraftProposal } from "@exodus/contracts/workspace";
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
  readonly proposal: DraftProposal;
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
