import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, useLocale } from "gt-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { CaretLeft, Tray, X } from "~/ui/icons";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";
import type { AttentionProjection, AttentionRow } from "../attention/attentionController";
import { InboxPanel, type InboxCardStatus } from "./InboxCard";
import { InboxHistoryGap } from "./InboxHistoryGap";
import { InboxSubscriptionHint } from "./sources/InboxSubscriptionHint";
import type { InboxActivityEntry } from "./inboxTypes";
import "./navigationInbox.css";

interface NavigationInboxProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projection: AttentionProjection;
  readonly status: InboxCardStatus;
  readonly notificationArchive?: ReactNode | undefined;
  readonly renderPendingCard: (row: AttentionRow) => ReactNode;
  readonly onOpenResource: (target: ResourceRef | undefined) => void;
  readonly onOpenActivityEntry: (entry: InboxActivityEntry) => boolean | Promise<boolean>;
}

export function NavigationInbox({ open, onOpenChange, ...content }: NavigationInboxProps) {
  const gt = useGT();
  const toggle = useRef<HTMLButtonElement>(null);
  const count = content.status === "ready" ? content.projection.anchor.pendingCount : 0;
  const label = count > 0 ? gt("Inbox, {count} waiting for you", { count }) : gt("Inbox");
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Companion's approval link unmounts its opener when it hands focus to the directory.
  useLayoutEffect(() => {
    if (open) toggle.current?.focus({ preventScroll: true });
  }, [open]);
  return (
    <div
      data-slot="navigation-inbox"
      data-open={open || undefined}
      onKeyDown={(event) => {
        if (
          open &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          event.preventDefault();
          onOpenChange(false);
          toggle.current?.focus();
        }
      }}
    >
      <header>
        <button
          ref={toggle}
          type="button"
          data-slot="navigation-inbox-toggle"
          aria-expanded={open}
          aria-label={open ? gt("Close inbox") : label}
          onClick={() => onOpenChange(!open)}
        >
          {open ? <CaretLeft size={14} aria-hidden /> : <Tray size={15} aria-hidden />}
          {!open && count > 0 && <sup aria-hidden="true">{count}</sup>}
        </button>
        {open && (
          <h2>
            <T>Inbox</T>
          </h2>
        )}
      </header>
      {open && (
        <section data-slot="navigation-inbox-list" aria-label={gt("Inbox")}>
          <InboxContents {...content} />
        </section>
      )}
    </div>
  );
}

function InboxContents({
  projection,
  status,
  renderPendingCard,
  onOpenResource,
  onOpenActivityEntry,
  notificationArchive,
}: Omit<NavigationInboxProps, "open" | "onOpenChange">) {
  const locale = useLocale();
  const { pendingItems, runningTasks, activityEntries } = projection.card;
  if (status !== "ready")
    return <InboxPanel {...projection.card} status={status} tab="needs-you" />;

  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
  const days = new Map<string, AttentionRow[]>();
  for (const row of pendingItems) {
    const day = date.format(new Date(row.item.occurredAt));
    const rows = days.get(day);
    if (rows) rows.push(row);
    else days.set(day, [row]);
  }
  return (
    <>
      {Array.from(days, ([day, rows]) => (
        <section key={day}>
          <h3>
            {day}
            <span>
              <T>Needs you</T> · {rows.length}
            </span>
          </h3>
          <ul>
            {rows.map((row) => (
              <li key={row.id} data-inbox-review-row="">
                {renderPendingCard({
                  ...row,
                  timestampLabel: time.format(new Date(row.item.occurredAt)),
                })}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {runningTasks.length > 0 && (
        <section>
          <h3>
            <T>Running</T>
          </h3>
          <ul>
            {runningTasks.map((task) => (
              <InboxEntry
                key={task.id}
                item={{ ...task, summary: task.title, timestampLabel: task.elapsedLabel }}
                onOpen={() => onOpenResource(projection.runningTargets.get(task.id))}
              />
            ))}
          </ul>
        </section>
      )}
      {notificationArchive}
      {activityEntries.length > 0 && (
        <section>
          <h3>
            <T>Activity</T>
          </h3>
          <ul>
            {activityEntries.map((entry) => (
              <InboxEntry key={entry.id} item={entry} onOpen={() => onOpenActivityEntry(entry)} />
            ))}
          </ul>
        </section>
      )}
      {!notificationArchive &&
        !pendingItems.length &&
        !runningTasks.length &&
        !activityEntries.length && (
          <>
            <InboxPanel {...projection.card} status={status} tab="needs-you" />
            <InboxSubscriptionHint />
          </>
        )}
      <Button
        size="compact"
        variant="ghost-muted"
        onClick={() => onOpenResource(projection.activityTarget)}
      >
        <T>View all activity</T>
      </Button>
    </>
  );
}

function InboxEntry({
  item,
  onOpen,
}: {
  readonly item: InboxActivityEntry;
  readonly onOpen: (() => boolean | Promise<boolean> | void) | undefined;
}) {
  const gt = useGT();
  const row = useRef<HTMLLIElement>(null);
  const opening = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  const listenerHistory =
    item.inboxObservationTarget !== undefined &&
    item.inboxObservationTarget.sourceRevision === undefined;
  async function openSource() {
    if (!onOpen || opening.current) return;
    opening.current = true;
    // The callback can either throw synchronously or reject its response.
    const didOpen = await Promise.resolve()
      .then(onOpen)
      .catch(() => false);
    opening.current = false;
    setUnavailable(didOpen === false);
  }
  if (item.tone === "gap")
    return (
      <li data-tone="gap">
        <InboxHistoryGap entry={item} onOpen={onOpen} />
      </li>
    );
  const status =
    item.tone === "failed" ? gt("Failed") : item.tone === "completed" ? gt("Completed") : null;
  const sourceLabel = status ? `${item.sourceLabel} · ${status}` : item.sourceLabel;
  const source = (
    <span data-slot="navigation-inbox-source">
      <span>{sourceLabel}</span>
      <time>{item.timestampLabel}</time>
    </span>
  );
  return (
    <li ref={row} data-tone={item.tone}>
      <Popover>
        <PopoverTrigger
          data-slot="navigation-inbox-message"
          aria-label={`${sourceLabel} · ${item.summary}`}
        >
          {source}
          <span>{item.summary}</span>
        </PopoverTrigger>
        <PopoverPopup
          anchor={row}
          side="right"
          align="start"
          sideOffset={16}
          padding="none"
          aria-label={item.summary}
        >
          <article data-slot="navigation-inbox-detail">
            <header>
              {source}
              <PopoverClose aria-label={gt("Close")}>
                <X size={14} aria-hidden />
              </PopoverClose>
            </header>
            <h3>{item.summary}</h3>
            {onOpen && (
              <Button size="compact" variant="ghost-muted" onClick={() => void openSource()}>
                {listenerHistory ? <T>View listener history</T> : <T>Go to source</T>}
              </Button>
            )}
            {unavailable && (
              <p role="status">
                <T>Access to this source is currently unavailable.</T>
              </p>
            )}
          </article>
        </PopoverPopup>
      </Popover>
    </li>
  );
}
