import { T, useGT } from "gt-react";
import { useState } from "react";

import { X } from "~/ui/icons";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import type { AttentionRow, DispatchAttentionCommand } from "../../attention/attentionController";
import {
  AttentionItemActions,
  type OpenAttentionSource,
} from "../../attention/AttentionItemActions";
import { InboxSourceMark } from "./InboxSourceMark";
import "../inboxNotificationArchive.css";

export function InboxPendingReviewCard({
  row,
  dispatch,
  onOpenSource,
}: {
  readonly row: AttentionRow;
  readonly dispatch: DispatchAttentionCommand;
  readonly onOpenSource?: OpenAttentionSource | undefined;
}) {
  const gt = useGT();
  const [reviewed, setReviewed] = useState(false);
  const isApproval =
    row.kind === "approval" || row.kind === "project-access" || row.kind === "host-access";
  const isQuestion = row.kind === "question";
  return (
    <article
      data-inbox-pending-review-card=""
      data-review-kind={isApproval ? "approval" : "question"}
    >
      <header>
        <span data-inbox-pending-source="">
          <InboxSourceMark kind={isApproval ? "approval" : "question"} />
          <span>{row.sourceLabel}</span>
        </span>
        <Popover
          onOpenChange={(open) => {
            if (open) setReviewed(true);
          }}
        >
          <PopoverTrigger
            data-inbox-text-action=""
            aria-label={
              isApproval
                ? gt("View approval")
                : isQuestion
                  ? gt("View question")
                  : gt("View details")
            }
          >
            {isApproval ? (
              <T>Waiting for approval</T>
            ) : isQuestion ? (
              <T>Reply</T>
            ) : (
              <T>View details</T>
            )}
          </PopoverTrigger>
          <PopoverPopup
            keepMounted
            data-inbox-pending-detail=""
            data-reveal-from-trigger=""
            side="right"
            align="start"
            sideOffset={14}
            aria-label={row.summary}
            padding="none"
          >
            <article>
              <header>
                <span data-inbox-pending-source="">
                  <InboxSourceMark kind={isApproval ? "approval" : "question"} />
                  {row.sourceLabel} · {row.timestampLabel}
                </span>
                <PopoverClose aria-label={gt("Close")} data-inbox-text-action="">
                  <X size={14} aria-hidden />
                </PopoverClose>
              </header>
              <h3>{row.summary}</h3>
              {isQuestion &&
                row.action?.kind === "question" &&
                row.item.detail &&
                row.item.detail !== row.summary && <p data-inbox-context="">{row.item.detail}</p>}
              {row.action?.kind === "work" && row.action.work.goal !== row.summary && (
                <p>{row.action.work.goal}</p>
              )}
              {!row.action && row.item.detail && <p>{row.item.detail}</p>}
              {reviewed && (
                <AttentionItemActions row={row} dispatch={dispatch} onOpenSource={onOpenSource} />
              )}
            </article>
          </PopoverPopup>
        </Popover>
      </header>
      <p data-inbox-pending-summary="">{row.summary}</p>
    </article>
  );
}
