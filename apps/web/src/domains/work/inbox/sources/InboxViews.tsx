import * as Schema from "effect/Schema";
import { getLocalStorageItem, setLocalStorageItem } from "~/host/storage/localStorage";
import { useGT } from "gt-react";
import { useState } from "react";
import {
  Archive,
  CalendarBlank,
  Clock,
  DotsThree,
  Envelope,
  Monitor,
  PushPin,
  RssSimple,
  Stack,
} from "~/ui/icons";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { Popover, PopoverPopup, PopoverTrigger } from "~/ui/overlays/popover";
import type { InboxObservedKind } from "../inboxTypes";

const groups = ["mail", "project", "feed", "calendar"] as const;
type SourceGroup = (typeof groups)[number];
export type InboxView = SourceGroup | "cards" | "timeline" | "archive";

const icons = {
  cards: Stack,
  mail: Envelope,
  project: Monitor,
  feed: RssSimple,
  calendar: CalendarBlank,
  timeline: Clock,
};
const storageKey = "exodus.inbox.hiddenSources";

function hiddenSources() {
  try {
    const saved = getLocalStorageItem(storageKey, Schema.Array(Schema.String));
    return groups.filter((k) => saved?.includes(k));
  } catch {
    return [];
  }
}
function sourceGroup(kind: InboxObservedKind) {
  switch (kind) {
    case "imap":
    case "gmail":
      return "mail";
    case "calendar":
      return "calendar";
    case "rss":
      return "feed";
    case "bot":
      return "cards";
    default:
      return "project";
  }
}

export function includesSource(view: InboxView, kind: InboxObservedKind) {
  return sourceGroup(kind) === view || (view === "cards" && kind === "environment");
}

export function availableSources(kinds: readonly InboxObservedKind[]) {
  const available = new Set(kinds.map(sourceGroup));
  return groups.filter((group) => available.has(group));
}

export function InboxViews({
  view,
  available,
  canArchive,
  select,
}: {
  readonly view: InboxView;
  readonly available: readonly SourceGroup[];
  readonly canArchive: boolean;
  readonly select: (view: InboxView) => void;
}) {
  const gt = useGT();
  const labels = {
    cards: gt("Cards"),
    mail: gt("Mail"),
    project: gt("Project"),
    feed: gt("Subscriptions"),
    calendar: gt("Calendar"),
    timeline: gt("Timeline"),
  };
  const [hidden, setHidden] = useState(hiddenSources);
  const [menu, setMenu] = useState(false);
  const visible = [
    "cards",
    ...available.filter((k) => !hidden.includes(k) || view === k),
    "timeline",
  ] as const;
  function pin(group: SourceGroup) {
    const next = hidden.includes(group) ? hidden.filter((k) => k !== group) : [...hidden, group];
    setHidden(next);
    try {
      setLocalStorageItem(storageKey, next, Schema.Array(Schema.String));
    } catch {
      /* Retain the choice for this panel when storage is disabled. */
    }
    if (view === group && next.includes(group)) select("cards");
  }
  return (
    <>
      <div data-inbox-options="">
        {canArchive && (
          <Tooltip>
            <TooltipTrigger
              type="button"
              aria-pressed={view === "archive"}
              aria-label={view === "archive" ? gt("Return to inbox") : gt("Archived")}
              onClick={() => select(view === "archive" ? "cards" : "archive")}
            >
              <Archive size={15} aria-hidden />
            </TooltipTrigger>
            <TooltipPopup>
              {view === "archive" ? gt("Return to inbox") : gt("Archived")}
            </TooltipPopup>
          </Tooltip>
        )}
        {available.length > 0 && (
          <Popover open={menu} onOpenChange={setMenu}>
            <PopoverTrigger aria-label={gt("Inbox sources")}>
              <DotsThree size={16} aria-hidden />
            </PopoverTrigger>
            <PopoverPopup align="end" padding="compact" aria-label={gt("Inbox sources")}>
              <div data-inbox-choices="">
                {available.map((k) => {
                  const Icon = icons[k];
                  return (
                    <div key={k}>
                      <button
                        type="button"
                        onClick={() => {
                          select(k);
                          setMenu(false);
                        }}
                      >
                        <Icon size={15} aria-hidden />
                        {labels[k]}
                      </button>
                      <button
                        type="button"
                        aria-label={gt("Pin {source}", { source: labels[k] })}
                        aria-pressed={!hidden.includes(k)}
                        onClick={() => pin(k)}
                      >
                        <PushPin
                          weight={hidden.includes(k) ? "regular" : "fill"}
                          size={14}
                          aria-hidden
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            </PopoverPopup>
          </Popover>
        )}
      </div>
      <div
        data-inbox-views=""
        role="group"
        aria-label={gt("Inbox")}
        onKeyDown={(event) => {
          if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          const next =
            buttons[
              (index + buttons.length + (event.key === "ArrowRight" ? 1 : -1)) % buttons.length
            ];
          next?.focus();
          next?.click();
        }}
      >
        {visible.map((k) => {
          const Icon = icons[k];
          return (
            <Tooltip key={k} disabled={view === k}>
              <TooltipTrigger
                type="button"
                aria-pressed={view === k}
                aria-label={labels[k]}
                onClick={() => select(k)}
              >
                <Icon size={15} aria-hidden />
                {view === k && <span>{labels[k]}</span>}
              </TooltipTrigger>
              <TooltipPopup>{labels[k]}</TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
    </>
  );
}
