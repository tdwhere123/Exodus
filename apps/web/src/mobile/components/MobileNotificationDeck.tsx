import {
  CaretDown,
  CaretUp,
  Envelope,
  FolderOpen,
  GitPullRequest,
  Lightning,
  RssSimple,
} from "@phosphor-icons/react";
import { motion } from "motion/react";
import type { ReactNode } from "react";
import { useGT } from "gt-react";

import type { InboxObservedKind } from "~/domains/work/inbox/inboxTypes";
import {
  EXODUS_EASE_SMOOTH,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import type { MobileNotificationDeckGroup } from "../mobileState";

function renderSourceIcon(kind: InboxObservedKind): ReactNode {
  switch (kind) {
    case "gmail":
    case "imap":
      return <Envelope size={15} weight="regular" />;
    case "pull-request":
    case "issue":
      return <GitPullRequest size={15} weight="regular" />;
    case "rss":
      return <RssSimple size={15} weight="regular" />;
    case "environment":
      return <FolderOpen size={15} weight="regular" />;
    default:
      return <Lightning size={15} weight="regular" />;
  }
}

export function MobileNotificationDeck({
  deck,
  expanded,
  onToggle,
}: {
  readonly deck: MobileNotificationDeckGroup;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const top = deck.items[0];
  if (!top) return null;
  const peekLevels = Math.min(2, Math.max(0, deck.items.length - 1));
  const icon = renderSourceIcon(deck.kind);

  if (expanded) {
    return (
      <section aria-label={gt("Expanded {source}", { source: deck.sourceLabel })}>
        <div data-mobile-part="deck-header">
          <span data-mobile-slot="meta" data-mobile-part="deck-source">
            <span data-mobile-part="deck-source-icon">{icon}</span>
            <span>
              {gt("{source} · Items: {count}", {
                source: deck.sourceLabel,
                count: deck.items.length,
              })}
            </span>
          </span>
          <button type="button" data-mobile-part="deck-collapse-btn" onClick={onToggle}>
            {gt("Collapse")} <CaretUp size={12} weight="bold" />
          </button>
        </div>
        <ol data-mobile-slot="notif-deck" data-open="true">
          {deck.items.map((item, idx) => (
            <motion.li
              key={item.id}
              data-mobile-slot="notif-card"
              data-mobile-part="deck-expanded-item"
              initial={reduced ? false : { opacity: 0, y: -8, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={
                reduced
                  ? INSTANT_TRANSITION
                  : {
                      duration: 0.2,
                      delay: Math.min(idx, 4) * 0.028,
                      ease: EXODUS_EASE_SMOOTH,
                    }
              }
            >
              <div data-mobile-slot="title" data-mobile-part="mb-sm">
                {item.title}
              </div>
              <div data-mobile-slot="body" data-mobile-part="body-compact mb-sm">
                {item.body}
              </div>
              <div data-mobile-slot="meta">{item.time}</div>
            </motion.li>
          ))}
        </ol>
      </section>
    );
  }

  return (
    <ol data-mobile-slot="notif-deck" data-open="false" data-peek-levels={peekLevels}>
      {peekLevels >= 2 ? (
        <li data-mobile-slot="notif-card" data-peek="2" aria-hidden="true" />
      ) : null}
      {peekLevels >= 1 ? (
        <li data-mobile-slot="notif-card" data-peek="1" aria-hidden="true" />
      ) : null}
      <li data-mobile-slot="notif-card">
        <button type="button" data-mobile-part="deck-card-btn" onClick={onToggle}>
          <div data-mobile-part="row-between-mb">
            <span data-mobile-slot="meta" data-mobile-part="deck-source">
              <span data-mobile-part="deck-source-icon">{icon}</span>
              <span>{deck.sourceLabel}</span>
            </span>
            {deck.items.length > 1 ? (
              <span data-mobile-slot="meta" data-mobile-part="deck-count">
                {gt("Items: {count}", { count: deck.items.length })}{" "}
                <CaretDown size={11} weight="bold" />
              </span>
            ) : null}
          </div>
          <div data-mobile-slot="title" data-mobile-part="mb-md">
            {top.title}
          </div>
          <div data-mobile-slot="body" data-mobile-part="body-compact mb-lg truncate">
            {top.body}
          </div>
          <div data-mobile-slot="meta">{top.time}</div>
        </button>
      </li>
    </ol>
  );
}
