import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, useLocale } from "gt-react";
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { CaretDown, PushPin, Tray, X } from "~/ui/icons";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";
import {
  ATTENTION_ARRIVAL_DURATION_MS,
  EXODUS_EASE_SMOOTH,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import type { AttentionProjection, AttentionRow } from "../attention/attentionController";
import { InboxPanel, type InboxCardStatus } from "./InboxCard";
import { InboxHistoryGap } from "./InboxHistoryGap";
import { InboxSubscriptionHint } from "./sources/InboxSubscriptionHint";
import { InboxNotificationArchiveArea, usePrivateSummaries } from "./InboxNotificationArchiveArea";
import { InboxViews, availableSources, includesSource, type InboxView } from "./sources/InboxViews";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import type { InboxSourceResult, InboxActivityEntry } from "./inboxTypes";
import "./navigationInbox.css";

interface NavigationInboxProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projection: AttentionProjection;
  readonly status: InboxCardStatus;
  readonly attentionScope?: string | null;
  readonly onViewChange?: () => void;
  readonly onRetry?: (() => void) | undefined;
  readonly archive: ComponentProps<typeof InboxNotificationArchiveArea> | undefined;
  readonly timeline: readonly InboxActivityEntry[];
  readonly historicalWork?: ReactNode | undefined;
  readonly renderPendingCard: (row: AttentionRow) => ReactNode;
  readonly onOpenResource: (target: ResourceRef | undefined) => void;
  readonly onPinWork?: (() => boolean) | undefined;
  readonly onOpenActivityEntry: (entry: InboxActivityEntry) => boolean | Promise<InboxSourceResult>;
}

export function NavigationInbox({ open, onOpenChange, ...content }: NavigationInboxProps) {
  const gt = useGT();
  const [chosen, choose] = useState<InboxView>("cards");
  const list = useRef<HTMLElement>(null);
  const available = availableSources([
    ...content.projection.connectedKinds,
    ...(content.archive?.notifications.map((n) => n.source.kind) ?? []),
  ]);
  const canArchive = content.archive?.environmentId != null;
  const view =
    chosen === "timeline" ||
    chosen === "cards" ||
    (chosen === "archive" ? canArchive : available.some((k) => k === chosen))
      ? chosen
      : "cards";
  if (chosen !== "cards" && (!open || view !== chosen)) choose("cards");
  function select(next: InboxView) {
    if (next !== view) content.onViewChange?.();
    choose(next);
    list.current?.scrollTo({ top: 0 });
  }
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
          <Tray size={open ? 18 : 15} aria-hidden />
          {!open && count > 0 && <sup aria-hidden="true">{count}</sup>}
        </button>
        {open && (
          <h2>
            <T>Inbox</T>
          </h2>
        )}
        {open && count > 0 && (
          <button
            type="button"
            data-inbox-count=""
            aria-label={label}
            onClick={() => select("cards")}
          >
            {count}
          </button>
        )}
        {open && content.status === "ready" && (
          <InboxViews view={view} available={available} canArchive={canArchive} select={select} />
        )}
      </header>
      {open && (
        <section ref={list} data-slot="navigation-inbox-list" aria-label={gt("Inbox")}>
          <InboxContents key={content.archive?.generation} {...content} view={view} />
        </section>
      )}
    </div>
  );
}

function InboxContents({
  projection,
  status,
  attentionScope,
  onRetry,
  renderPendingCard,
  onOpenResource,
  onPinWork,
  onOpenActivityEntry,
  archive,
  timeline,
  historicalWork,
  view,
}: Omit<NavigationInboxProps, "open" | "onOpenChange"> & { readonly view: InboxView }) {
  const locale = useLocale();
  const gt = useGT();
  const [pinFailed, setPinFailed] = useState(false);
  const { pendingItems, runningTasks, activityEntries } = projection.card;
  const pendingList = useRef<HTMLDivElement>(null);
  const previousAttention = useRef<{
    scope: string;
    ids: Set<string>;
    workflowReady: boolean;
  } | null>(null);
  const cue = useRef<Animation | null>(null);
  const reducedMotion = useExodusReducedMotion();

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- compare authorized Inbox snapshots and play one DOM-only cue for a new visible request; never animate a first snapshot or history
  useLayoutEffect(() => {
    const prior = previousAttention.current;
    if (status !== "ready" || !attentionScope) {
      previousAttention.current = null;
      cue.current?.cancel();
      return;
    }
    const ids = prior?.scope === attentionScope ? prior.ids : new Set<string>();
    const arrivals = new Set(
      pendingItems
        .filter(
          (row) =>
            !ids.has(row.id) &&
            row.action !== null &&
            (row.action.kind !== "workflow-question" ||
              (prior?.workflowReady && row.action.canAnswer)),
        )
        .map((row) => row.id),
    );
    // Consume every seen ID, including the initial snapshot and rows whose details are not ready.
    // Returning to a tab or a previously observed row cannot replay the cue.
    for (const row of pendingItems) ids.add(row.id);
    previousAttention.current = {
      scope: attentionScope,
      ids,
      workflowReady: projection.workflowReady,
    };
    if (
      prior?.scope !== attentionScope ||
      view !== "cards" ||
      reducedMotion ||
      document.visibilityState !== "visible"
    ) {
      cue.current?.cancel();
      return;
    }
    if (arrivals.size === 0) return;
    const list = pendingList.current;
    const viewport = list?.closest('[data-slot="navigation-inbox-list"]')?.getBoundingClientRect();
    if (!list || !viewport) return;
    const card = Array.from(list.querySelectorAll<HTMLElement>("[data-inbox-attention-id]"))
      .filter((row) => arrivals.has(row.dataset.inboxAttentionId ?? ""))
      .map((row) => row.querySelector<HTMLElement>("[data-inbox-pending-review-card]"))
      .find((candidate) => {
        if (!candidate) return false;
        const rect = candidate.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom;
      });
    if (
      !card ||
      typeof card.animate !== "function" ||
      window.matchMedia("(forced-colors: active)").matches
    )
      return;
    cue.current?.cancel();
    const paper = getComputedStyle(card).backgroundColor;
    cue.current = card.animate(
      [
        { backgroundColor: "color-mix(in srgb, var(--ex-accent) 12%, " + paper + ")" },
        { backgroundColor: paper },
      ],
      {
        duration: ATTENTION_ARRIVAL_DURATION_MS,
        easing: "cubic-bezier(" + EXODUS_EASE_SMOOTH.join(",") + ")",
      },
    );
    cue.current.id = "exodus-attention-arrival";
  }, [attentionScope, pendingItems, projection.workflowReady, reducedMotion, status, view]);

  if (status !== "ready")
    return <InboxPanel {...projection.card} status={status} onRetry={onRetry} tab="needs-you" />;

  const notices = archive?.notifications.filter((n) => includesSource(view, n.source.kind)) ?? [];
  const cards = view === "cards";
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const time = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
  const days = new Map<string, AttentionRow[]>();
  for (const row of pendingItems) {
    const day = row.item.occurredAt
      ? date.format(new Date(row.item.occurredAt))
      : gt("Time unknown");
    const rows = days.get(day);
    if (rows) rows.push(row);
    else days.set(day, [row]);
  }
  return (
    <>
      <div ref={pendingList} hidden={!cards} data-inbox-pending-list="">
        {projection.card.pendingNotice && <p role="status">{projection.card.pendingNotice}</p>}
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
                <li key={row.id} data-inbox-review-row="" data-inbox-attention-id={row.id}>
                  {renderPendingCard({
                    ...row,
                    timestampLabel: row.item.occurredAt
                      ? time.format(new Date(row.item.occurredAt))
                      : row.timestampLabel,
                  })}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div key={view} data-inbox-page={view}>
        {cards && runningTasks.length > 0 && (
          <section>
            <h3>
              <T>Running</T>
              {onPinWork && (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Pin background work")}
                  onClick={() => setPinFailed(!onPinWork())}
                >
                  <PushPin size={13} aria-hidden />
                </Button>
              )}
            </h3>
            {pinFailed && (
              <p role="status">
                <T>Close a floating view and try again.</T>
              </p>
            )}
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
        {archive && (view === "archive" || notices.length > 0 || archive.onRetryVerification) && (
          <InboxNotificationArchiveArea
            {...archive}
            notifications={notices}
            navigation={view === "archive" ? "archive" : "cards"}
          />
        )}
        {view === "timeline" && (timeline.length > 0 || !archive?.onRetryVerification) && (
          <InboxTimeline entries={timeline} onOpen={onOpenActivityEntry} />
        )}
        {!cards &&
          view !== "archive" &&
          view !== "timeline" &&
          !archive?.onRetryVerification &&
          !notices.length && (
            <div data-inbox-empty="">
              <p>
                <T>No notifications yet.</T>
              </p>
              <InboxSubscriptionHint />
            </div>
          )}
        {cards && activityEntries.length > 0 && (
          <section>
            <h3>
              <T>Recent activity</T>
            </h3>
            <ul>
              {activityEntries.map((entry) => (
                <InboxEntry key={entry.id} item={entry} onOpen={() => onOpenActivityEntry(entry)} />
              ))}
            </ul>
          </section>
        )}
        {cards || view === "timeline" ? historicalWork : null}
        {cards &&
          !projection.card.pendingNotice &&
          !historicalWork &&
          !archive?.onRetryVerification &&
          !notices.length &&
          !pendingItems.length &&
          !runningTasks.length &&
          !activityEntries.length && (
            <>
              <InboxPanel {...projection.card} status={status} tab="needs-you" />
              <InboxSubscriptionHint />
            </>
          )}
      </div>
      <p className="text-(length:--ex-text-caption) text-(--ex-text-muted)">
        <T>Explore subscriptions, events and background work in Activity.</T>
      </p>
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

function InboxTimeline({
  entries,
  onOpen,
}: {
  readonly entries: readonly InboxActivityEntry[];
  readonly onOpen: NavigationInboxProps["onOpenActivityEntry"];
}) {
  const summaries = usePrivateSummaries();
  const gt = useGT();
  const [limit, setLimit] = useState(6);
  const groups: InboxActivityEntry[][] = [];
  for (const entry of entries) {
    const source = entry.observedSource;
    const previous = groups.at(-1);
    const first = previous?.[0];
    const item = source ? { ...entry, summary: summaries[source.kind] ?? entry.summary } : entry;
    if (
      previous &&
      first?.occurredAt &&
      entry.occurredAt &&
      source &&
      source.scope === first.observedSource?.scope &&
      source.kind === first.observedSource.kind &&
      new Date(first.occurredAt).toDateString() === new Date(entry.occurredAt).toDateString() &&
      Math.abs(Date.parse(first.occurredAt) - Date.parse(entry.occurredAt)) < 10 * 60_000
    ) {
      previous.push(item);
    } else groups.push([item]);
    if (groups.length > limit) break;
  }
  function message(entry: InboxActivityEntry) {
    return <InboxEntry key={entry.id} item={entry} compact onOpen={() => onOpen(entry)} />;
  }
  return (
    <section data-inbox-timeline="">
      {!groups.length && (
        <p data-inbox-empty="">
          <T>No notifications yet.</T>
        </p>
      )}
      <ul>
        {groups.slice(0, limit).map((group) => {
          const first = group[0]!;
          if (group.length === 1) return message(first);
          return (
            <li key={first.id}>
              <Collapsible>
                <CollapsibleTrigger data-inbox-batch="">
                  <time>{first.timestampLabel}</time>
                  <span>{first.sourceLabel}</span>
                  {first.observedSource?.kind !== "bot" && <span>{group.length}</span>}
                  <CaretDown size={12} aria-hidden />
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <ul>{group.map(message)}</ul>
                </CollapsiblePanel>
              </Collapsible>
            </li>
          );
        })}
      </ul>
      {groups.length > limit && (
        <Button variant="ghost-muted" size="compact" onClick={() => setLimit(limit + 12)}>
          {gt("Earlier")}
        </Button>
      )}
    </section>
  );
}

function InboxEntry({
  item,
  onOpen,
  compact = false,
}: {
  readonly item: InboxActivityEntry;
  readonly compact?: boolean;
  readonly onOpen: (() => boolean | Promise<InboxSourceResult> | void) | undefined;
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
      .then<InboxSourceResult | void>(onOpen)
      .catch(() => false);
    opening.current = false;
    if (didOpen !== "superseded") setUnavailable(didOpen === false);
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
          {compact ? <time>{item.timestampLabel}</time> : source}
          <span>{item.summary}</span>
        </PopoverTrigger>
        <PopoverPopup
          data-reveal-from-trigger=""
          width="md"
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
