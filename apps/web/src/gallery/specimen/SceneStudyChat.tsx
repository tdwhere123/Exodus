import { useReducedMotion } from "motion/react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import {
  type BranchRailTurn,
  type BranchRailVisibleRange,
  SmartBranchRail,
} from "~/domains/conversation/branch-rail/SmartBranchRail";
import { ForkHeaderBar } from "~/domains/conversation/fork/ForkHeaderBar";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ArrowDown, FolderSimple, IdentificationCard } from "~/ui/icons";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { SpecimenComposer } from "./composer/SpecimenComposer";
import { COPY, type SpecimenContext } from "./specimenData";
import { pick } from "./i18n/localizedCopy";
import { botHistory, forkTitle } from "./conversation/botHistories";
import { HistoryDetails } from "./conversation/HistoryDetails";
const COMPOSER_RESERVE = 132;
function sameRange(left: BranchRailVisibleRange | null, right: BranchRailVisibleRange | null) {
  return left?.start === right?.start && left?.end === right?.end;
}

export function StudyConversation({
  context,
  headerAccessory,
}: {
  readonly context: SpecimenContext;
  readonly headerAccessory?: ReactNode;
}) {
  const { locale, companionAnchorRef } = context;
  const reducedMotion = useReducedMotion() ?? false;
  const hostRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const { directory, activity } = context,
    id = directory.activeId;
  const branchId = activity.branches[id] ?? "main",
    isFork = branchId !== "main";
  const turns = [...botHistory(id, locale), ...(activity.turns[id] ?? [])];
  const path = turns.filter(
    (t) => t.branchId === branchId || (isFork && (t.id === "design" || t.id === "boundary")),
  );
  const [visibleRange, setVisibleRange] = useState<BranchRailVisibleRange | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const companion = directory.bot?.displayName ?? "";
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

  const onSelectTurn = (turn: BranchRailTurn) => {
    if (!path.some((t) => t.id === turn.id)) activity.setBranch(id, turn.branchId);
    requestAnimationFrame(() => scrollToMessage(turn.id));
  };
  const toggle = () => context.setSlot(context.slot === "companion" ? null : "companion");
  const landmarks: Record<string, NonNullable<BranchRailTurn["landmark"]>> = {
    scope: {
      kind: "chapter",
      label: pick({ zh: "章节 · 联系人排序", en: "Chapter · Contact ordering" }, locale),
    },
    criteria: {
      kind: "segment",
      label: pick({ zh: "执行段 · Exodus 项目", en: "Segment · Exodus project" }, locale),
    },
  };
  const items = turns.map((turn) => ({
    ...turn,
    ...(id === "mira" && landmarks[turn.id] && { landmark: landmarks[turn.id] }),
    kind: "turn" as const,
    markdown: turn.text,
    authorLabel: turn.role === "user" ? COPY.you[locale] : companion,
    timestamp: "09:32",
    branchLabel: turn.branchId === "copies" ? forkTitle[locale] : undefined,
  }));
  function bringBack() {
    const source = path.findLast((t) => t.role === "assistant");
    if (!source) return;
    activity.append(id, {
      role: "user",
      branchId: "main",
      parentId: turns.findLast((t) => t.branchId === "main")?.id ?? null,
      text: source.text,
      citation: source.id,
    });
    activity.setBranch(id, "main");
  }
  return (
    <div data-sp="conversation" ref={hostRef}>
      {isFork ? (
        <ForkHeaderBar
          title={forkTitle[locale]}
          sourceLabel={companion}
          modelLabel={context.models.catalog.find((m) => m.slug === activity.forkModel)!.name}
          onSelectModel={() =>
            hostRef.current
              ?.querySelector<HTMLButtonElement>('[data-testid="specimen-model-picker-trigger"]')
              ?.click()
          }
          onBringBack={bringBack}
          onBack={() => activity.setBranch(id, "main")}
          companionOpen={context.slot === "companion"}
          companionAnchorRef={companionAnchorRef}
          onToggleCompanion={toggle}
        />
      ) : (
        <header data-sp="conv-header">
          <button type="button" data-testid="specimen-conversation-name" onClick={toggle}>
            {companion}
          </button>
          {headerAccessory && (
            <span data-slot="room-project">
              <FolderSimple size={14} aria-hidden="true" />
              Exodus
            </span>
          )}
          <span className="flex-1" />
          {headerAccessory}
          <button
            type="button"
            data-sp="icon-btn"
            ref={companionAnchorRef}
            aria-label={pick({ zh: "伴侣小卡", en: "Companion card" }, locale)}
            aria-pressed={context.slot === "companion"}
            onClick={toggle}
          >
            <IdentificationCard size={17} />
          </button>
        </header>
      )}
      <div data-sp="timeline-frame">
        <div
          ref={timelineRef}
          data-sp="timeline"
          data-testid="specimen-timeline"
          onScroll={() => {
            if (!frame.current) frame.current = requestAnimationFrame(measure);
          }}
        >
          <div data-sp="column">
            {path.map((entry, index) => (
              <div key={entry.id} data-sp="turn">
                <article
                  data-sp="msg"
                  data-role={entry.role}
                  data-path-index={index}
                  data-message-id={entry.id}
                >
                  {entry.citation && (
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={() => {
                        activity.setBranch(id, "copies");
                        requestAnimationFrame(() => scrollToMessage(entry.citation!));
                      }}
                    >
                      {forkTitle[locale]} ↗
                    </button>
                  )}
                  {entry.references?.map((ref) => (
                    <small key={ref}>{ref}</small>
                  ))}
                  <div data-sp={entry.role === "user" ? "bubble" : undefined}>
                    <ChatMarkdown text={entry.text} cwd={undefined} theme={context.appearance} />
                  </div>
                </article>
                {!isFork && (
                  <HistoryDetails context={context} turn={entry.id} jump={scrollToMessage} />
                )}
              </div>
            ))}
          </div>
        </div>
        <div aria-hidden data-sp="top-fade" data-ex-scroll-fade="" />
        <div data-sp="branch-rail">
          <SmartBranchRail
            items={items}
            activeBranchId={branchId}
            visibleRange={visibleRange}
            timelineRef={timelineRef}
            hostRef={hostRef}
            onSelectTurn={onSelectTurn}
          />
        </div>
        <div data-sp="composer-dock">
          <ComposerSurface.Veil data-sp="veil" />
          {!atLatest && (
            <button
              data-sp="latest"
              type="button"
              onClick={() =>
                timelineRef.current?.scrollTo({
                  top: timelineRef.current.scrollHeight,
                  behavior: reducedMotion ? "auto" : "smooth",
                })
              }
            >
              <ArrowDown size={13} />
              {pick(COPY.backToLatest, locale)}
            </button>
          )}
          <SpecimenComposer
            context={{ ...context, queuePaused: id === "ren" && !isFork && context.queuePaused }}
            recipientName={companion}
            scope={isFork ? "fork" : "main"}
            onResume={() => {
              let parentId = path.at(-1)?.id ?? null;
              for (const text of [
                { zh: "先保留暂存区的回归用例。", en: "Keep the staging regression case." },
                {
                  zh: "再核对切换副本时的选中项。",
                  en: "Then check the selection when switching copies.",
                },
              ]) {
                parentId = activity.append(id, {
                  text: text[locale],
                  role: "user",
                  branchId,
                  parentId,
                });
              }
            }}
            onSend={(text) => {
              activity.append(id, {
                text,
                references: activity.references[context.draftKey] ?? [],
                branchId,
                parentId: path.at(-1)?.id ?? null,
                role: "user",
              });
              requestAnimationFrame(() =>
                timelineRef.current?.scrollTo({ top: timelineRef.current.scrollHeight }),
              );
            }}
          />
        </div>
      </div>
    </div>
  );
}
