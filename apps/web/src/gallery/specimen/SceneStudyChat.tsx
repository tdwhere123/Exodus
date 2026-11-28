import { motion, useReducedMotion } from "motion/react";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import {
  type BranchRailSourceItem,
  type BranchRailTurn,
  type BranchRailVisibleRange,
  SmartBranchRail,
} from "~/domains/conversation/branch-rail/SmartBranchRail";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ArrowDown, GitFork, Robot } from "~/ui/icons";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { FirstMeeting } from "./SceneEmptyOptionC";
import { SpecimenComposer } from "./SpecimenComposer";
import { SpecimenShell } from "./SpecimenShell";
import {
  COPY,
  MAIN_BRANCH,
  neighbor,
  pick,
  SPECIMEN_FORKS,
  SPECIMEN_MESSAGES,
  SPECIMEN_WORKER,
  type SpecimenContext,
  type SpecimenMessage,
  specimenPath,
} from "./specimenData";

const COMPANION_ID: NeighborAvatarId = "mira";
// Clears the floating composer island when deciding which turns are actually readable.
const COMPOSER_RESERVE = 132;

function forkLabel(branchId: string, locale: SpecimenContext["locale"]) {
  const fork = SPECIMEN_FORKS.find(({ id }) => id === branchId);
  return fork ? pick(fork.label, locale) : undefined;
}

function railItems(locale: SpecimenContext["locale"]): BranchRailSourceItem[] {
  const companion = neighbor(COMPANION_ID).displayName;
  const turns: BranchRailSourceItem[] = SPECIMEN_MESSAGES.map((entry) => ({
    kind: "turn",
    id: entry.id,
    role: entry.role,
    branchId: entry.branchId,
    parentId: entry.parentId,
    markdown: pick(entry.body, locale),
    authorLabel: entry.role === "user" ? pick(COPY.you, locale) : companion,
    timestamp: entry.time,
    branchLabel: forkLabel(entry.branchId, locale),
  }));
  // The delegated worker row rides in the same stream; the rail's type contract drops it.
  return [...turns, { kind: "worker", id: SPECIMEN_WORKER.id }];
}

function TimelineMessage({
  entry,
  index,
  context,
}: {
  readonly entry: SpecimenMessage;
  readonly index: number;
  readonly context: SpecimenContext;
}) {
  const text = pick(entry.body, context.locale);
  return (
    <article
      data-sp="msg"
      data-role={entry.role}
      data-path-index={index}
      data-message-id={entry.id}
    >
      {entry.role === "user" ? (
        <div data-sp="bubble">
          <ChatMarkdown text={text} cwd={undefined} theme={context.appearance} />
        </div>
      ) : (
        <ChatMarkdown text={text} cwd={undefined} theme={context.appearance} />
      )}
      <time data-sp="msg-time">{entry.time}</time>
    </article>
  );
}

function sameRange(left: BranchRailVisibleRange | null, right: BranchRailVisibleRange | null) {
  return left?.start === right?.start && left?.end === right?.end;
}

export interface StudyConversationProps {
  readonly context: SpecimenContext;
  readonly nameRef?: Ref<HTMLButtonElement>;
  readonly rightAnchorRef?: Ref<HTMLSpanElement>;
  readonly nameExpanded?: boolean;
  readonly onNameClick?: () => void;
  readonly headerAccessory?: ReactNode;
  /** Floating layers that position against the conversation frame. */
  readonly overlay?: ReactNode;
  /** Glides the reading column left to make room for a docked companion card. */
  readonly columnShift?: number;
}

export function StudyConversation({
  context,
  nameRef,
  rightAnchorRef,
  nameExpanded,
  onNameClick,
  headerAccessory,
  overlay,
  columnShift = 0,
}: StudyConversationProps) {
  const { locale } = context;
  const reducedMotion = useReducedMotion() ?? false;
  const hostRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const [branchId, setBranchId] = useState(MAIN_BRANCH);
  const [extraMessages, setExtraMessages] = useState<readonly SpecimenMessage[]>([]);
  const [visibleRange, setVisibleRange] = useState<BranchRailVisibleRange | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const basePath = specimenPath(branchId);
  const path = branchId === MAIN_BRANCH ? [...basePath, ...extraMessages] : basePath;
  const companion = neighbor(COMPANION_ID);

  const measure = () => {
    frame.current = 0;
    const timeline = timelineRef.current;
    if (!timeline) return;
    const top = timeline.scrollTop + 48;
    const bottom = timeline.scrollTop + timeline.clientHeight - COMPOSER_RESERVE;
    let start: number | null = null;
    let end: number | null = null;
    for (const element of timeline.querySelectorAll<HTMLElement>("[data-path-index]")) {
      if (element.offsetTop + element.offsetHeight > top && element.offsetTop < bottom) {
        const index = Number(element.dataset.pathIndex);
        start ??= index;
        end = index;
      }
    }
    const next = start === null || end === null ? null : { start, end };
    setVisibleRange((current) => (sameRange(current, next) ? current : next));
    setAtLatest(timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 32);
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- opens the timeline at the latest turn and reads its first visible window from the DOM
  useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline) return;
    timeline.scrollTop = timeline.scrollHeight;
    // A short thread never scrolls, so announce the first window explicitly.
    timeline.dispatchEvent(new Event("scroll"));
  }, [timelineRef]);

  const scrollToMessage = (messageId: string) => {
    timelineRef.current
      ?.querySelector(`[data-message-id="${messageId}"]`)
      ?.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" });
  };

  const showBranch = (nextBranchId: string, focusId?: string) => {
    flushSync(() => setBranchId(nextBranchId));
    measure();
    if (focusId) scrollToMessage(focusId);
  };

  const onSelectTurn = (turn: BranchRailTurn) => {
    if (path.some((entry) => entry.id === turn.id)) scrollToMessage(turn.id);
    else showBranch(turn.branchId, turn.id);
  };

  const viewingFork = forkLabel(branchId, locale);

  return (
    <div
      data-sp="conversation"
      ref={hostRef}
      data-column-shifted={columnShift > 0 || undefined}
      style={{ "--sp-column-shift": `${columnShift}px` } as CSSProperties}
    >
      <header data-sp="conv-header">
        <button
          ref={nameRef}
          type="button"
          data-sp="conv-name"
          aria-expanded={onNameClick ? (nameExpanded ?? false) : undefined}
          data-testid="specimen-conversation-name"
          onClick={onNameClick}
        >
          {companion.displayName}
        </button>
        {headerAccessory}
        {rightAnchorRef ? <span ref={rightAnchorRef} data-sp="conv-right-anchor" /> : null}
      </header>
      <div data-sp="timeline-frame">
        <div
          ref={timelineRef}
          data-sp="timeline"
          data-testid="specimen-timeline"
          onScroll={() => {
            if (frame.current === 0) frame.current = requestAnimationFrame(measure);
          }}
        >
          <div data-sp="column">
            {viewingFork ? (
              <div data-sp="fork-banner" role="status">
                <GitFork aria-hidden size={14} weight="duotone" />
                <span data-sp="fork-banner-text">
                  {pick(COPY.viewingFork, locale)} · {viewingFork}
                </span>
                <button type="button" onClick={() => showBranch(MAIN_BRANCH)}>
                  {pick(COPY.bringBack, locale)}
                </button>
                <button type="button" onClick={() => showBranch(MAIN_BRANCH)}>
                  {pick(COPY.backToMain, locale)}
                </button>
              </div>
            ) : null}
            {path.map((entry, index) => {
              const isNew = entry.id.startsWith("user-draft-");
              return (
                <motion.div
                  key={entry.id}
                  data-sp="turn"
                  initial={isNew ? { opacity: 0, y: 10 } : false}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2, ease: [0.22, 0.61, 0.36, 1] }}
                >
                  <TimelineMessage entry={entry} index={index} context={context} />
                  {entry.id === SPECIMEN_WORKER.afterId ? (
                    <div data-sp="worker-row">
                      <Robot aria-hidden size={14} weight="light" />
                      <span>
                        {companion.displayName} {pick(COPY.delegated, locale)}
                      </span>
                    </div>
                  ) : null}
                  {SPECIMEN_FORKS.filter(
                    (fork) =>
                      fork.id !== branchId &&
                      SPECIMEN_MESSAGES.find((candidate) => candidate.branchId === fork.id)
                        ?.parentId === entry.id,
                  ).map((fork) => (
                    <button
                      key={fork.id}
                      type="button"
                      data-sp="fork-chip"
                      onClick={() =>
                        showBranch(
                          fork.id,
                          SPECIMEN_MESSAGES.find((candidate) => candidate.branchId === fork.id)?.id,
                        )
                      }
                    >
                      <GitFork aria-hidden size={12} weight="duotone" />
                      {pick(COPY.forkHere, locale)} · {pick(fork.label, locale)}
                    </button>
                  ))}
                </motion.div>
              );
            })}
          </div>
        </div>
        <div aria-hidden data-sp="top-fade" data-ex-scroll-fade="" />
        <div data-sp="branch-rail">
          <SmartBranchRail
            items={railItems(locale)}
            activeBranchId={branchId}
            visibleRange={visibleRange}
            onSelectTurn={onSelectTurn}
            timelineRef={timelineRef}
            hostRef={hostRef}
          />
        </div>
        <div data-sp="composer-dock">
          <ComposerSurface.Veil data-sp="veil" />
          {atLatest ? null : (
            <button
              type="button"
              data-sp="latest"
              data-ex-glass="dropdown"
              onClick={() => {
                const timeline = timelineRef.current;
                timeline?.scrollTo({
                  top: timeline.scrollHeight,
                  behavior: reducedMotion ? "auto" : "smooth",
                });
              }}
            >
              <ArrowDown aria-hidden size={13} />
              {pick(COPY.backToLatest, locale)}
            </button>
          )}
          <SpecimenComposer
            context={context}
            recipientName={companion.displayName}
            scope={viewingFork ? "fork" : "main"}
            onSend={(text) => {
              const parentId = path.at(-1)?.id ?? null;
              const next: SpecimenMessage = {
                id: `user-draft-${Date.now()}`,
                role: "user",
                branchId: MAIN_BRANCH,
                parentId,
                time: "09:36",
                body: { zh: text, en: text },
              };
              setExtraMessages((prev) => [...prev, next]);
              requestAnimationFrame(() => {
                const timeline = timelineRef.current;
                timeline?.scrollTo({
                  top: timeline.scrollHeight,
                  behavior: reducedMotion ? "auto" : "smooth",
                });
              });
            }}
          />
        </div>
        {overlay}
      </div>
    </div>
  );
}

export function SceneStudyChat({ context }: { readonly context: SpecimenContext }) {
  const [contactId, setContactId] = useState<NeighborAvatarId>(COMPANION_ID);
  return (
    <SpecimenShell context={context} contactId={contactId} onContactChange={setContactId}>
      {contactId === COMPANION_ID ? (
        <StudyConversation context={context} />
      ) : (
        <FirstMeeting context={context} neighborId={contactId} onNeighborChange={setContactId} />
      )}
    </SpecimenShell>
  );
}
