import type { InboxNotificationArchiveEntry } from "@exodus/contracts/observation";
import { T, useGT } from "gt-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { Archive, ArrowBendUpLeft } from "~/ui/icons";
import type { SaveArchive } from "./inboxArchiveController";
import { InboxSourceMark } from "./cards/InboxSourceMark";
import type { InboxBotSource, InboxHostPlatform, InboxObservedKind } from "./inboxTypes";
import { useInboxArchiveSwipe } from "./useInboxArchiveSwipe";

type ArchiveAction = {
  readonly entry: InboxNotificationArchiveEntry;
  readonly save: SaveArchive;
  readonly onSaved: (archived: boolean) => void;
};

export interface InboxNotificationCardProps {
  readonly message: { readonly summary: string; readonly timestampLabel: string };
  readonly kind?: InboxObservedKind | undefined;
  readonly googleCalendar?: boolean;
  readonly archiveAction?: ArchiveAction | undefined;
  readonly sourceLabel: string;
  readonly hostPlatform?: InboxHostPlatform | null | undefined;
  readonly responsibleBot?: InboxBotSource | undefined;
  readonly onOpenSource?: (() => Promise<boolean>) | undefined;
  readonly onExpandGroup?: (() => void) | undefined;
  readonly groupControl?: ReactNode;
  readonly tucked?: 1 | 2 | undefined;
  readonly hidden?: boolean | undefined;
}

function SwipeFeedback() {
  return (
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
  );
}

function NotificationDetail({
  id,
  open,
  timestampLabel,
  kind,
  onOpenSource,
  archiveControl,
}: {
  readonly id: string;
  readonly open: boolean;
  readonly timestampLabel: string;
  readonly kind: InboxObservedKind | undefined;
  readonly onOpenSource: (() => Promise<boolean>) | undefined;
  readonly archiveControl: ReactNode;
}) {
  const opening = useRef(false);
  const [sourceUnavailable, setSourceUnavailable] = useState(false);
  async function openSource() {
    if (!onOpenSource || opening.current) return;
    opening.current = true;
    const didOpen = await onOpenSource().catch(() => false);
    opening.current = false;
    setSourceUnavailable(!didOpen);
  }

  return (
    <div id={id} hidden={!open} data-inbox-single-detail="">
      <header>
        <span>{timestampLabel}</span>
        {onOpenSource && (
          <button type="button" data-inbox-text-action="" onClick={() => void openSource()}>
            <T>Go to source</T>
          </button>
        )}
      </header>
      {(kind === "gmail" || kind === "imap") && (
        <p>
          <T>Mail content is not shown in the inbox.</T>
        </p>
      )}
      {kind && kind !== "bot" && kind !== "environment" && (
        <p>
          {archiveControl ? (
            <T>Archiving only changes this inbox, not the source.</T>
          ) : (
            <T>Read-only here. Archiving is unavailable for this notification.</T>
          )}
        </p>
      )}
      {sourceUnavailable && (
        <p role="status">
          <T>Access to this source is currently unavailable.</T>
        </p>
      )}
      {archiveControl}
    </div>
  );
}

export function InboxNotificationCard({
  message,
  kind,
  googleCalendar = false,
  archiveAction,
  sourceLabel,
  hostPlatform,
  responsibleBot,
  onOpenSource,
  onExpandGroup,
  groupControl,
  tucked,
  hidden,
}: InboxNotificationCardProps) {
  const gt = useGT();
  const detailId = useId();
  const row = useRef<HTMLLIElement>(null);
  const inflight = useRef(false);
  const [detail, setDetail] = useState(false);
  const [state, setState] = useState<"idle" | "pending" | "conflict" | "failed">("idle");
  const wantArchive = archiveAction?.entry.archivedAt === null;
  const interactive = tucked === undefined && !hidden;
  const visibleSource =
    kind === "bot" && responsibleBot && responsibleBot.name !== sourceLabel
      ? `${responsibleBot.name} · ${sourceLabel}`
      : sourceLabel;

  async function commit() {
    const element = row.current;
    if (inflight.current || !element || !interactive || !archiveAction) return;
    inflight.current = true;
    const document = element.ownerDocument;
    const hadFocus = element.contains(document.activeElement);
    const fallback = element
      .closest("[data-inbox-notifications]")
      ?.querySelector<HTMLButtonElement>("[data-inbox-archive-view]");
    setState("pending");
    const outcome = await Promise.resolve()
      .then(() => archiveAction.save(archiveAction.entry, wantArchive))
      .catch(() => "failed" as const);
    inflight.current = false;
    setState(outcome === "ok" ? "idle" : outcome);
    if (outcome === "ok") archiveAction.onSaved(wantArchive);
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
    ? gt("Archive {notification}", { notification: message.summary })
    : gt("Unarchive {notification}", { notification: message.summary });
  const archiveControl = archiveAction && (
    <button
      type="button"
      data-inbox-text-action=""
      data-archive-notification=""
      aria-label={actionLabel}
      aria-disabled={state === "pending"}
      onClick={() => void commit()}
    >
      {wantArchive ? <Archive size={13} aria-hidden /> : <ArrowBendUpLeft size={13} aria-hidden />}
      {state === "pending" ? <T>Saving…</T> : action}
    </button>
  );

  return (
    <li
      {...swipe}
      ref={row}
      data-inbox-notice=""
      data-inbox-kind={kind}
      data-writable={wantArchive && interactive ? "" : undefined}
      data-peek={tucked}
      data-receipt-pending={state === "pending" ? "" : undefined}
      inert={!interactive}
      hidden={hidden}
      aria-hidden={!interactive || undefined}
    >
      <SwipeFeedback />
      <article
        data-inbox-message-paper=""
        data-expand-group-on-paper={onExpandGroup && interactive ? "" : undefined}
        onClick={(event) => {
          const target = event.target;
          if (
            !interactive ||
            !onExpandGroup ||
            !(target instanceof Element) ||
            target.closest("button, a, [data-inbox-single-detail]")
          )
            return;
          const selection = event.currentTarget.ownerDocument.getSelection();
          if (
            selection &&
            !selection.isCollapsed &&
            event.currentTarget.contains(selection.anchorNode)
          )
            return;
          onExpandGroup();
        }}
      >
        <div data-inbox-message-content="">
          <header>
            <span data-inbox-source-label="">{visibleSource}</span>
            <div data-inbox-message-aux="">
              <button
                type="button"
                data-inbox-text-action=""
                data-inbox-single-toggle=""
                aria-expanded={detail}
                aria-controls={detailId}
                aria-label={
                  detail
                    ? gt("Collapse message: {title}", { title: message.summary })
                    : gt("Expand message: {title}", { title: message.summary })
                }
                onClick={() => setDetail((current) => !current)}
              >
                {detail ? <T>Collapse</T> : <T>Expand</T>}
              </button>
              <InboxSourceMark
                kind={kind ?? "archive"}
                googleCalendar={googleCalendar}
                hostPlatform={hostPlatform}
                responsibleBot={responsibleBot}
              />
            </div>
          </header>
          <p data-notification-text="">{message.summary}</p>
          <NotificationDetail
            id={detailId}
            open={detail}
            timestampLabel={message.timestampLabel}
            kind={kind}
            onOpenSource={onOpenSource}
            archiveControl={wantArchive ? archiveControl : null}
          />
          <footer data-inbox-message-footer="">
            {groupControl}
            {!wantArchive && archiveControl}
            {!detail && <time>{message.timestampLabel}</time>}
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
