import type { InboxNotificationArchiveEntry } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useLocale } from "gt-react";
import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { Archive, CaretDown } from "~/ui/icons";
import {
  PANEL_TRANSITION,
  CARD_EXIT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { Button } from "~/ui/primitives/button";
import { InboxNotificationCard } from "./InboxNotificationCard";
import { useArchivedInboxNotifications, type SaveArchive } from "./inboxArchiveController";
import type {
  InboxSourceResult,
  InboxActivityEntry,
  InboxHostPlatform,
  InboxObservedKind,
  InboxObservedSource,
} from "./inboxTypes";
import { inboxObservedKinds } from "./inboxTypes";
import { InboxSubscriptionHint } from "./sources/InboxSubscriptionHint";
import { hasExactObservation } from "./sources/inboxSourceAccess";
import "./inboxNotificationArchive.css";

export interface ObservedNotification {
  readonly activity: InboxActivityEntry;
  readonly source: InboxObservedSource;
  readonly archive?: InboxNotificationArchiveEntry;
  readonly openActivity?: () => void;
  readonly pinActivity?: (() => boolean) | undefined;
}

function groupNotifications(
  notifications: readonly ObservedNotification[],
  category: InboxObservedKind,
) {
  const grouped = new Map<string, ObservedNotification[]>();
  for (const notice of notifications) {
    if (notice.source.kind !== category) continue;
    const group = grouped.get(notice.source.scope);
    if (group) group.push(notice);
    else grouped.set(notice.source.scope, [notice]);
  }
  return grouped;
}

function ArchivedMessages({
  environmentId,
  generation,
  save,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
  readonly save: SaveArchive;
  readonly onSaved: (archived: boolean) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestamp = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const page = useArchivedInboxNotifications(environmentId, generation, cursors.at(-1) ?? null);
  if (page.status === "loading")
    return (
      <p aria-live="polite">
        <T>Loading archived notifications…</T>
      </p>
    );
  if (page.status === "error")
    return (
      <div data-inbox-archive-page-actions="">
        <span role="alert">
          <T>Could not open archived notifications.</T>
        </span>
        <Button
          size="compact"
          variant="ghost-muted"
          onClick={() => (cursors.length === 0 ? page.retry() : setCursors([]))}
        >
          <T>Retry</T>
        </Button>
      </div>
    );

  const nextCursor = page.nextCursor;
  return (
    <>
      {page.entries.length === 0 ? (
        <p data-inbox-archive-note="">
          <T>No archived notifications here.</T>
        </p>
      ) : (
        <ul data-inbox-deck="" data-open="">
          {page.entries.map((entry) => (
            <InboxNotificationCard
              message={{
                summary: entry.summaryTitle,
                timestampLabel: timestamp.format(new Date(entry.occurredAt)),
              }}
              key={entry.target.deliveryId}
              archiveAction={{ entry, save, onSaved }}
              sourceLabel={gt("Observation")}
            />
          ))}
        </ul>
      )}
      {(cursors.length > 0 || nextCursor !== null) && (
        <div data-inbox-archive-page-actions="">
          {cursors.length > 0 && (
            <Button
              variant="ghost-muted"
              size="compact"
              onClick={() => setCursors((trail) => trail.slice(0, -1))}
            >
              <T>Previous page</T>
            </Button>
          )}
          {nextCursor !== null && (
            <Button
              variant="ghost-muted"
              size="compact"
              onClick={() => setCursors((trail) => [...trail, nextCursor])}
            >
              <T>Next page</T>
            </Button>
          )}
        </div>
      )}
    </>
  );
}

function uniformFlip(
  list: HTMLUListElement,
  before: ReadonlyMap<Element, DOMRect>,
  opening: boolean,
) {
  const transition = opening ? PANEL_TRANSITION : CARD_EXIT_TRANSITION;
  const animations: Animation[] = [];
  for (const element of list.children) {
    const old = before.get(element);
    if (!old || !(element instanceof HTMLElement) || element.hidden) continue;
    const after = element.getBoundingClientRect();
    if (!after.width) continue;
    const end = getComputedStyle(element).transform;
    const matrix = new DOMMatrixReadOnly(end === "none" ? undefined : end);
    const x = old.left + old.width / 2 - after.left - after.width / 2 + matrix.e;
    const y = old.bottom - after.bottom + matrix.f;
    const scale = (old.width / after.width) * matrix.a;
    if (
      Math.abs(x - matrix.e) < 0.1 &&
      Math.abs(y - matrix.f) < 0.1 &&
      Math.abs(scale - matrix.a) < 0.001
    )
      continue;
    animations.push(
      element.animate(
        [{ transform: `translate(${x}px, ${y}px) scale(${scale})` }, { transform: end }],
        {
          duration: transition.duration * 1000,
          easing: `cubic-bezier(${transition.ease.join(", ")})`,
        },
      ),
    );
  }
  return () => {
    for (const animation of animations) animation.cancel();
  };
}

function NotificationDeck({
  notices,
  save,
  onSaved,
  onOpen,
  sourceLabel,
  privateSummary,
  kind,
  hostPlatform,
}: {
  readonly notices: readonly ObservedNotification[];
  readonly save: SaveArchive;
  readonly onSaved: (archived: boolean) => void;
  readonly onOpen: (entryId: string) => Promise<InboxSourceResult>;
  readonly sourceLabel: string;
  readonly privateSummary: string | undefined;
  readonly kind: InboxObservedKind;
  readonly hostPlatform: InboxHostPlatform | null;
}) {
  const gt = useGT();
  const id = useId();
  const reduced = useExodusReducedMotion();
  const list = useRef<HTMLUListElement>(null);
  const before = useRef<{
    readonly expanded: boolean;
    readonly positions: ReadonlyMap<Element, DOMRect>;
  } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [focused, setFocused] = useState(false);
  const incoming = new Map(notices.map((notice) => [notice.activity.id, notice]));
  const incomingIds = [...incoming.keys()];
  const signature = JSON.stringify(incomingIds);
  const [sequence, setSequence] = useState<{
    readonly latest: string;
    readonly shown: readonly string[];
    readonly waiting: boolean;
  }>({ latest: signature, shown: incomingIds, waiting: false });
  const held = sequence.shown.filter((row) => incoming.has(row));
  const shouldQueue = (expanded || focused || sequence.waiting) && held.length > 0;
  const visibleIds = shouldQueue ? held : incomingIds;
  const countPending = incomingIds.length - visibleIds.length;
  if (sequence.latest !== signature) {
    setSequence({ latest: signature, shown: visibleIds, waiting: countPending > 0 });
  }

  function toggleExpanded() {
    if (!reduced && list.current) {
      before.current = {
        expanded: !expanded,
        positions: new Map(
          [...list.current.children]
            .filter((e) => e instanceof HTMLElement && !e.hidden)
            .map((e) => [e, e.getBoundingClientRect()]),
        ),
      };
      for (const animation of list.current.getAnimations({ subtree: true })) {
        if (
          animation.effect instanceof KeyframeEffect &&
          animation.effect.target?.hasAttribute("data-inbox-notice")
        ) {
          animation.cancel();
        }
      }
    }
    setExpanded((current) => !current);
  }

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- FLIP measures real card elements after their React disclosure layout commits.
  useLayoutEffect(() => {
    const starts = before.current;
    before.current = null;
    if (list.current && starts?.expanded === expanded && !reduced) {
      return uniformFlip(list.current, starts.positions, expanded);
    }
  }, [expanded, reduced]);

  const styles: CSSProperties & { readonly "--inbox-peek-levels": number } = {
    "--inbox-peek-levels": Math.max(0, Math.min(2, visibleIds.length - 1)),
  };
  return (
    <section
      data-inbox-deck-group=""
      aria-label={sourceLabel}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !expanded) return;
        const button = event.currentTarget.querySelector<HTMLButtonElement>(
          "[data-inbox-group-toggle]",
        );
        if (!button) return;
        event.preventDefault();
        button.focus();
        toggleExpanded();
      }}
      onFocusCapture={(event) => {
        if (!event.target.closest("[data-inbox-notice]")) return;
        setFocused(true);
        for (const animation of list.current?.getAnimations({ subtree: true }) ?? []) {
          if (
            animation.effect instanceof KeyframeEffect &&
            animation.effect.target?.hasAttribute("data-inbox-notice")
          ) {
            animation.cancel();
          }
        }
      }}
      onBlurCapture={(event) => {
        if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget))
          setFocused(false);
      }}
    >
      <ul id={id} ref={list} data-inbox-deck="" data-open={expanded || undefined} style={styles}>
        {visibleIds.map((deliveryId, index) => {
          const notice = incoming.get(deliveryId);
          if (!notice) return null;
          const back = !expanded && index > 0;
          const canToggle = index === 0 && visibleIds.length > 1;
          return (
            <InboxNotificationCard
              key={deliveryId}
              message={
                privateSummary !== undefined
                  ? { ...notice.activity, summary: privateSummary }
                  : notice.activity
              }
              googleCalendar={notice.source.calendarAccess === "google"}
              githubFeed={
                kind === "rss" &&
                (notice.source.label === "github.blog" || notice.source.label === "github.com")
              }
              kind={kind}
              archiveAction={notice.archive ? { entry: notice.archive, save, onSaved } : undefined}
              sourceLabel={sourceLabel}
              hostPlatform={hostPlatform}
              responsibleBot={notice.source.responsibleBot}
              onOpenActivity={notice.openActivity}
              onPinActivity={notice.pinActivity}
              onOpenSource={
                kind === "bot" || hasExactObservation(notice.activity)
                  ? () => onOpen(notice.activity.id)
                  : undefined
              }
              onExpandGroup={canToggle && !expanded ? toggleExpanded : undefined}
              groupControl={
                canToggle ? (
                  <button
                    data-inbox-text-action=""
                    data-inbox-group-toggle=""
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={id}
                    onClick={toggleExpanded}
                  >
                    <span className="sr-only">
                      {expanded
                        ? gt("Collapse group")
                        : kind === "bot"
                          ? gt("Expand results")
                          : gt("Expand group · {count} items", { count: visibleIds.length })}
                    </span>
                    {kind !== "bot" && <span aria-hidden="true">{visibleIds.length}</span>}
                    <CaretDown size={12} aria-hidden />
                  </button>
                ) : null
              }
              tucked={back ? (index === 1 ? 1 : 2) : undefined}
              hidden={back && index > 2}
            />
          );
        })}
      </ul>
      <span role="status" className="sr-only">
        {kind !== "bot" && countPending > 0
          ? gt("{count} new notifications are waiting.", { count: countPending })
          : ""}
      </span>
      {countPending > 0 && (
        <Button
          size="compact"
          variant="ghost-muted"
          onClick={() => setSequence({ latest: signature, shown: incomingIds, waiting: false })}
        >
          {kind === "bot"
            ? gt("Show latest results")
            : gt("Show {count} new notifications", { count: countPending })}
        </Button>
      )}
    </section>
  );
}

// An older Host can forward a credential-bearing target as the title. Keep all
// connector summaries local, including timeline and accessible labels.
export function usePrivateSummaries() {
  const gt = useGT();
  return {
    gmail: gt("Mail update"),
    imap: gt("Mail update"),
    calendar: gt("Calendar update"),
    issue: gt("Issue update"),
    "pull-request": gt("Pull request update"),
    rss: gt("Feed update"),
    environment: undefined,
    bot: undefined,
  };
}

function OrdinaryNotifications({
  notifications,
  save,
  onSaved,
  onOpen,
  hostPlatform,
}: {
  readonly notifications: readonly ObservedNotification[];
  readonly save: SaveArchive;
  readonly onSaved: (archived: boolean) => void;
  readonly onOpen: (entryId: string) => Promise<InboxSourceResult>;
  readonly hostPlatform: InboxHostPlatform | null;
}) {
  const gt = useGT();
  const types = {
    gmail: gt("Gmail"),
    imap: gt("IMAP"),
    calendar: gt("Calendar"),
    issue: gt("Issues"),
    "pull-request": gt("Pull requests"),
    environment: gt("Environment"),
    bot: gt("Bot"),
    rss: gt("RSS"),
  };
  const privateSummary = usePrivateSummaries();
  if (!notifications.length)
    return (
      <p data-inbox-archive-note="">
        <InboxSubscriptionHint />
      </p>
    );
  return inboxObservedKinds.map((kind) => {
    const groups = [...groupNotifications(notifications, kind)].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    if (groups.length === 0) return null;
    return (
      <section data-inbox-category={kind} key={kind} aria-label={types[kind]}>
        {groups.map(([id, group], index) => {
          const source = group[0]?.source;
          const calendar = source?.calendarAccess;
          const provider =
            calendar === "google"
              ? gt("Google Calendar")
              : calendar === "caldav"
                ? "CalDAV"
                : calendar === "ics"
                  ? "ICS"
                  : types[kind];
          const label =
            kind === "gmail"
              ? gt("Gmail account {number}", { number: index + 1 })
              : source?.label
                ? groups.filter(([, candidate]) => candidate[0]?.source.label === source.label)
                    .length > 1
                  ? gt("{source} · {number}", { source: source.label, number: index + 1 })
                  : source.label
                : groups.length === 1
                  ? kind === "environment"
                    ? group[0]!.activity.sourceLabel
                    : provider
                  : gt("{source} · {number}", { source: provider, number: index + 1 });
          return (
            <NotificationDeck
              key={id}
              kind={kind}
              hostPlatform={hostPlatform}
              sourceLabel={label}
              privateSummary={privateSummary[kind]}
              notices={group}
              save={save}
              onSaved={onSaved}
              onOpen={onOpen}
            />
          );
        })}
      </section>
    );
  });
}

export function InboxNotificationArchiveArea({
  environmentId,
  generation,
  notifications,
  save,
  onOpen,
  hostPlatform = null,
  navigation,
  onViewChange,
  onRetryVerification,
}: {
  readonly onRetryVerification?: (() => void) | undefined;
  readonly onViewChange?: (() => void) | undefined;
  readonly navigation?: "archive" | "cards";
  readonly environmentId: EnvironmentId | null;
  readonly generation: number;
  readonly notifications: readonly ObservedNotification[];
  readonly save: SaveArchive;
  readonly onOpen: (entryId: string) => Promise<InboxSourceResult>;
  readonly hostPlatform?: InboxHostPlatform | null;
}) {
  const gt = useGT();
  const [archives, showArchives] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const onSaved = (archived: boolean) =>
    setAnnouncement(archived ? gt("Notification archived.") : gt("Notification unarchived."));
  const view = useId();
  const showingArchive =
    (navigation ? navigation === "archive" : archives) && environmentId !== null;
  return (
    <section data-inbox-notifications="">
      {!navigation && environmentId !== null && (
        <header>
          <span>{showingArchive ? <T>Archived notifications</T> : <T>Observed messages</T>}</span>
          <button
            type="button"
            data-inbox-text-action=""
            data-inbox-archive-view=""
            aria-expanded={showingArchive}
            aria-controls={view}
            onClick={() => {
              onViewChange?.();
              showArchives((current) => !current);
            }}
          >
            <Archive size={14} aria-hidden />
            {showingArchive ? <T>Return to inbox</T> : <T>Archived</T>}
          </button>
        </header>
      )}
      {!showingArchive && onRetryVerification && (
        <div data-inbox-archive-page-actions="">
          <span role="alert">
            <T>Some notifications could not be checked.</T>
          </span>
          <Button size="compact" variant="ghost-muted" onClick={onRetryVerification}>
            <T>Retry</T>
          </Button>
        </div>
      )}
      <div id={view}>
        {showingArchive && environmentId !== null ? (
          <ArchivedMessages
            environmentId={environmentId}
            generation={generation}
            save={save}
            onSaved={onSaved}
          />
        ) : onRetryVerification && !notifications.length ? null : (
          <OrdinaryNotifications
            notifications={notifications}
            save={save}
            onSaved={onSaved}
            onOpen={onOpen}
            hostPlatform={hostPlatform}
          />
        )}
      </div>
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </section>
  );
}
