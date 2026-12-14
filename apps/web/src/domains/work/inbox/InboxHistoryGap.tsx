import { T } from "gt-react";

import { Button } from "~/ui/primitives/button";
import type { InboxActivityEntry } from "./inboxTypes";
import "./inboxNotificationArchive.css";

export function InboxHistoryGap({
  entry,
  onOpen,
}: {
  readonly entry: InboxActivityEntry;
  readonly onOpen?: (() => void) | undefined;
}) {
  return (
    <article data-inbox-history-gap="">
      <span data-inbox-source-chip="">{entry.sourceLabel}</span>
      {entry.summary !== entry.sourceLabel && <span data-inbox-gap-detail="">{entry.summary}</span>}
      <strong>
        <T>History gap</T>
      </strong>
      <span data-inbox-gap-detail="">
        <T>This subscription’s history is incomplete. Some changes may be missing.</T>
      </span>
      {onOpen && (
        <Button size="compact" variant="ghost-muted" onClick={onOpen}>
          <T>Go to source</T>
        </Button>
      )}
    </article>
  );
}
