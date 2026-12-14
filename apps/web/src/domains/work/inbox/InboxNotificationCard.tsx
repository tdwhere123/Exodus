import type { InboxNotificationArchiveEntry } from "@exodus/contracts/observation";
import { T, useGT, useLocale } from "gt-react";
import { useRef, useState } from "react";

import { Archive, ArrowBendUpLeft } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import type { SaveArchive } from "./inboxArchiveController";
import { useInboxArchiveSwipe } from "./useInboxArchiveSwipe";

export interface InboxNotificationCardProps {
  readonly entry: InboxNotificationArchiveEntry;
  readonly save: SaveArchive;
  readonly onSaved: (archived: boolean) => void;
  readonly sourceLabel: string;
  readonly onOpenSource?: (() => void) | undefined;
  readonly tucked?: 1 | 2 | undefined;
  readonly hidden?: boolean | undefined;
}

export function InboxNotificationCard({
  entry,
  save,
  onSaved,
  sourceLabel,
  onOpenSource,
  tucked,
  hidden,
}: InboxNotificationCardProps) {
  const gt = useGT();
  const locale = useLocale();
  const row = useRef<HTMLLIElement>(null);
  const inflight = useRef(false);
  const [state, setState] = useState<"idle" | "pending" | "conflict" | "failed">("idle");
  const wantArchive = entry.archivedAt === null;
  const interactive = tucked === undefined && !hidden;

  async function commit() {
    const element = row.current;
    if (inflight.current || !element || !interactive) return;
    inflight.current = true;
    const document = element.ownerDocument;
    const hadFocus = element.contains(document.activeElement);
    const fallback = element
      .closest("[data-inbox-notifications]")
      ?.querySelector<HTMLButtonElement>("[data-inbox-archive-view]");
    setState("pending");
    const outcome = await Promise.resolve()
      .then(() => save(entry, wantArchive))
      .catch(() => "failed" as const);
    inflight.current = false;
    setState(outcome === "ok" ? "idle" : outcome);
    if (outcome === "ok") onSaved(wantArchive);
    // Leave focus on another card or control if the user navigated during the request.
    if (
      outcome === "ok" &&
      hadFocus &&
      (element.contains(document.activeElement) || document.activeElement === document.body)
    ) {
      fallback?.focus({ preventScroll: true });
    }
  }

  const swipe = useInboxArchiveSwipe(wantArchive && interactive && state !== "pending", commit);
  const action = wantArchive ? gt("Archive") : gt("Unarchive");
  const actionLabel = wantArchive
    ? gt("Archive {notification}", { notification: entry.summaryTitle })
    : gt("Unarchive {notification}", { notification: entry.summaryTitle });
  const stamp = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(entry.occurredAt),
  );

  return (
    <li
      {...swipe}
      ref={row}
      data-inbox-notice=""
      data-writable={wantArchive && interactive ? "" : undefined}
      data-peek={tucked}
      data-receipt-pending={state === "pending" ? "" : undefined}
      inert={!interactive}
      hidden={hidden}
      aria-hidden={!interactive || undefined}
    >
      <div data-inbox-swipe-bed="" aria-hidden="true">
        <span>
          <Archive size={15} />
          <span data-swipe-idle="">
            <T>Archive</T>
          </span>
          <span data-swipe-armed="">
            <T>Release to archive</T>
          </span>
          <span data-swipe-busy="">
            <T>Archiving…</T>
          </span>
        </span>
      </div>
      <article data-inbox-message-paper="">
        <div data-inbox-message-content="">
          <header>
            <span data-inbox-source-chip="">{sourceLabel}</span>
            <time dateTime={entry.occurredAt}>{stamp}</time>
          </header>
          <p data-notification-text="">{entry.summaryTitle}</p>
          <footer>
            {onOpenSource && (
              <Button size="compact" variant="ghost-muted" onClick={onOpenSource}>
                <T>Go to source</T>
              </Button>
            )}
            <Button
              size="compact"
              variant="ghost-muted"
              data-archive-notification=""
              aria-label={actionLabel}
              aria-disabled={state === "pending"}
              onClick={() => void commit()}
            >
              {wantArchive ? (
                <Archive size={14} aria-hidden />
              ) : (
                <ArrowBendUpLeft size={14} aria-hidden />
              )}
              {state === "pending" ? <T>Saving…</T> : action}
            </Button>
          </footer>
          {state === "conflict" && (
            <p role="alert" data-inbox-archive-error="">
              <T>This notification changed. Review it and try again.</T>
            </p>
          )}
          {state === "failed" && (
            <p role="alert" data-inbox-archive-error="">
              <T>Could not update this notification. Try again.</T>
            </p>
          )}
        </div>
      </article>
    </li>
  );
}
