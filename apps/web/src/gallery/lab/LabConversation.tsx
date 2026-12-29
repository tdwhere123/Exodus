import { randomUUID } from "~/host/identity/clientIds";
import type {
  TimelineWindowAroundResponse,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import {
  BindingId,
  MessageId,
  Revision,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { useMessages } from "gt-react";
import * as DateTime from "effect/DateTime";
import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { CaretUp, GitFork, X } from "~/ui/icons";
import { useDeskPeers } from "./desk/DeskConversations";
import { pick } from "../specimen/i18n/localizedCopy";
import { ContextMeter } from "./desk/ContextMeter";
import "./desk/deskChat.css";
import { ConversationBranchHistory } from "~/domains/conversation/history/ConversationBranchHistory";
import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import {
  ConversationTimelineContent,
  type TimelineSlotControls,
  timelineItemKey,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { resolveExodusAppearance } from "~/ui/theme";
import { LabComposer, LabPreferences, useLabConversation } from "./LabComposer";
import { useLabClockValue } from "./labClock";
import { WorkContext, WorkerPreview, useLabScript } from "./streaming/WorkReplay";
import { WorkLogPreview } from "./streaming/WorkLogPreview";
import type { LabRenderContext } from "./labExperiment";
import { revealedLength } from "./streaming/streamingScript";

const createdAt = "2026-01-01T09:24:00.000Z";

function message(
  target: ReturnType<typeof useLabConversation>["target"],
  order: number,
  role: "user" | "bot",
  text: string,
  streaming = false,
): TimelineWindowItem {
  const { conversationId } = target;
  const bindingId = BindingId.make(conversationId + ":binding");
  const threadId = ThreadId.make(conversationId + ":thread");
  const turnItemId = TurnItemId.make(conversationId + ":" + order);
  const runId = RunId.make(conversationId + ":" + Math.floor(order / 2));
  const messageId = MessageId.make(turnItemId);
  const startedAt = DateTime.makeUnsafe(Date.parse(createdAt) + order * 60000);
  const base = {
    id: turnItemId,
    threadId,
    runId,
    messageId,
    text,
    ordinal: order,
    startedAt,
    updatedAt: DateTime.add(startedAt, { milliseconds: text.length + (streaming ? 0 : 1) }),
    completedAt: streaming ? null : startedAt,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    title: null,
  };
  return {
    conversationId,
    bindingId,
    bindingGeneration: 1,
    threadId,
    runId,
    turnItemId,
    messageId,
    projectId: target.projectId,
    displayOrder: order,
    textPreview: text,
    createdAt: DateTime.formatIso(startedAt),
    item:
      role === "user"
        ? {
            ...base,
            type: "user_message",
            status: "completed",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            attachments: [],
          }
        : {
            ...base,
            type: "assistant_message",
            status: streaming ? "running" : "completed",
            streaming,
          },
  };
}

/** Replace only the data source. Rendering, scrolling, history jumps and the editor use the shipping views. */
export function LabConversation({
  context,
  visible = true,
  desk = false,
  documentPanel = false,
  onBranch,
  forkHeader,
  panelIdentity,
  header,
  leftToolbarSlot,
}: {
  readonly context: LabRenderContext;
  readonly visible?: boolean;
  readonly desk?: boolean;
  readonly documentPanel?: boolean;
  readonly onBranch?: ((order: number, text: string) => void) | undefined;
  readonly forkHeader?: ReactNode;
  readonly panelIdentity?: ReactNode;
  readonly header?: ReactNode;
  readonly leftToolbarSlot?: ReactNode;
}) {
  const translate = useMessages();
  const { clock, locale } = context;
  const markdown = use(MarkdownHostContext);
  const { turns, target, playback, compact, setCompact } = useLabConversation();
  const [splitAt, setSplitAt] = useState<number | null>(null);
  const primary = useLabScript(locale);
  const script = playback?.script ?? primary;
  const work = use(WorkContext);
  const { responseStreamingMode } = use(LabPreferences);
  const count = useLabClockValue(clock, (s) => {
    const length = revealedLength(script.schedule, s.timeMs);
    return responseStreamingMode === "turn" && length < script.reply.length ? 0 : length;
  });
  const playing = useLabClockValue(clock, (s) => s.playing);
  const run = useLabClockValue(clock, (s) => s.runId);
  const items = script.history.map((turn, i) => message(target, i, turn.role, turn.body));
  const interrupted = new Set<number>();
  for (const turn of turns.slice(0, -1)) {
    items.push(message(target, items.length, "user", turn.prompt));
    if (!turn.complete) interrupted.add(items.length);
    items.push(message(target, items.length, "bot", turn.reply));
  }
  const prompt = message(target, items.length, "user", turns.at(-1)?.prompt ?? script.prompt);
  items.push(prompt);
  const last = message(
    target,
    items.length,
    "bot",
    script.reply.slice(0, count),
    playing && count < script.reply.length,
  );
  items.push(last);
  // Pin the boundary when the user lifts the panel. Later turns stay in the same window.
  const boundary = desk && splitAt !== null && splitAt < items.length ? splitAt : 0;
  const canLift = desk && !documentPanel && target.kind === "main" && items.length > 2;
  const { forks, reveal, setReveal } = useDeskPeers();
  const panel = useRef<HTMLDivElement>(null);
  const emptyFork = target.kind === "fork" && !script.prompt && !turns.length;
  const paneMode = emptyFork ? "new-fork" : boundary;
  const previousMode = useRef(paneMode);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- transfer focus only on deliberate navigation, never on background remounts
  useEffect(() => {
    const switchedPanel = previousMode.current !== paneMode;
    previousMode.current = paneMode;
    const destination = reveal?.destination === "origin" ? reveal.fork.origin : reveal?.fork.owner;
    if (
      !visible ||
      documentPanel ||
      (!switchedPanel && destination?.conversationId !== target.conversationId)
    )
      return;
    const focus = () =>
      panel.current
        ?.querySelector<HTMLTextAreaElement>('[data-slot="composer-input"]')
        ?.focus({ preventScroll: true });
    if (reveal?.destination !== "branch") {
      focus();
      return;
    }
    // The dock attaches its retained view to the new tab after the child commits.
    const frame = requestAnimationFrame(() => {
      focus();
      setReveal?.(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [paneMode, visible, documentPanel, reveal, setReveal, target.conversationId]);
  const forkLink =
    onBranch &&
    ((item: TimelineWindowItem) => {
      const row = items[item.displayOrder];
      if (
        row?.item.type !== "assistant_message" ||
        row.item.streaming ||
        interrupted.has(row.displayOrder) ||
        !row.item.text ||
        (row === last && count < script.reply.length)
      )
        return null;
      const text = row.item.text;
      const fork = forks.find(
        (f) => f.origin.conversationId === target.conversationId && f.cutOrder === row.displayOrder,
      );
      const label = fork?.title(translate);
      return (
        <button
          type="button"
          data-fork-link={label ? "existing" : "new"}
          onClick={() => onBranch(row.displayOrder, text)}
          aria-label={
            label
              ? pick({ zh: "打开分支「" + label + "」", en: "Open branch " + label }, locale)
              : undefined
          }
        >
          <GitFork size={13} aria-hidden />
          {label ?? pick({ zh: "从这里分支", en: "Branch from here" }, locale)}
        </button>
      );
    });
  const composer = (
    <>
      <LabComposer
        inPanel={documentPanel || boundary > 0 || !!forkHeader}
        clock={clock}
        script={script}
        locale={locale}
        leftToolbarSlot={leftToolbarSlot}
      />
      {desk && (
        <div data-desk-footer="">
          <ContextMeter locale={locale} compact={compact} onChange={setCompact} />
          {canLift && !boundary && (
            <button
              type="button"
              data-chat-lift=""
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onClick={() => setSplitAt(items.length - 2)}
            >
              <CaretUp size={11} aria-hidden />
              {pick({ zh: "小窗对话", en: "Open chat panel" }, locale)}
            </button>
          )}
        </div>
      )}
    </>
  );
  const live = emptyFork ? (
    <div data-fork-start="">{composer}</div>
  ) : (
    <LabWindow
      forkLink={forkLink}
      key={locale + ":" + run + ":" + boundary}
      windowKey={run + ":" + locale + ":" + boundary}
      items={boundary ? items.slice(boundary) : items}
      visible={visible}
      header={header}
      composer={composer}
      activity={
        work || compact ? (
          <>
            {work && <WorkLogPreview work={work} />}
            {compact && (
              <div data-context-break="">
                {pick({ zh: "上下文已压缩 · 演示", en: "Context compacted · Demo" }, locale)}
              </div>
            )}
          </>
        ) : null
      }
    />
  );
  return (
    <MarkdownHostContext
      value={{
        ...markdown,
        defaultCodeWrap: desk ? context.typography?.values.wrap : markdown?.defaultCodeWrap,
        theme: resolveExodusAppearance(context.theme),
        diffThemeName: undefined,
      }}
    >
      {desk ? (
        <div
          data-desk-chat=""
          data-lifted={boundary > 0 || undefined}
          data-document-window={documentPanel || undefined}
          data-branch-window={!!forkHeader || undefined}
        >
          {boundary > 0 && (
            <LabWindow
              key={locale + ":" + boundary}
              windowKey={"history:" + locale + ":" + boundary}
              items={items.slice(0, boundary)}
              forkLink={forkLink}
              visible={visible}
            />
          )}
          <div data-chat-window="" ref={panel}>
            {forkHeader}
            {boundary > 0 && (
              <div data-chat-panel-bar="">
                {panelIdentity}
                <button
                  type="button"
                  data-chat-close=""
                  aria-label={pick({ zh: "收起小窗", en: "Close chat panel" }, locale)}
                  onClick={() => setSplitAt(null)}
                >
                  <X size={13} aria-hidden />
                </button>
              </div>
            )}
            {live}
          </div>
        </div>
      ) : (
        live
      )}
      {visible && work && <WorkerPreview />}
    </MarkdownHostContext>
  );
}

function RevealOrigin({ controls }: { controls: TimelineSlotControls }) {
  const { reveal, setReveal } = useDeskPeers();
  const row =
    reveal?.destination === "origin" &&
    controls.items.find(
      (item) =>
        item.conversationId === reveal.fork.origin.conversationId &&
        item.displayOrder === reveal.fork.cutOrder,
    );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- only the mounted window containing the source can consume the return request
  useEffect(() => {
    if (!row || !controls.canOpenAnchor) return;
    controls.openAnchor(
      { bindingId: row.bindingId, turnItemId: row.turnItemId },
      { revealLoaded: true },
    );
    setReveal?.(undefined);
  }, [controls, row, setReveal]);
  return null;
}

function LabWindow({
  forkLink,
  items,
  windowKey,
  visible,
  header,
  composer,
  activity,
}: {
  items: TimelineWindowItem[];
  windowKey: string;
  visible: boolean;
  header?: ReactNode;
  composer?: ReactNode;
  activity?: ReactNode;
  forkLink?: ((item: TimelineWindowItem) => ReactNode) | undefined;
}) {
  const { sessionId, target } = useLabConversation();
  const { conversationId } = target;
  const bodyRef = useRef<HTMLDivElement>(null);
  const last = items.at(-1)!;
  const prompt = items.at(-2);
  const snapshot: TimelineWindowAroundResponse = {
    conversationId,
    snapshotVersion: items.length,
    totalVisibleTurns: items.length,
    items,
    anchor: null,
    targetDisplayOrder: last.displayOrder,
    anchorsInWindow: [],
    hasOlder: false,
    hasNewer: false,
    olderCursor: null,
    newerCursor: null,
  };
  const cursor = {
    kind: "timeline_item" as const,
    bindingId: last.bindingId,
    turnItemId: last.turnItemId,
  };
  return (
    <ConversationTimelineContent
      retentionKey={sessionId + ":" + windowKey}
      conversationId={conversationId}
      environmentId={null}
      visible={visible}
      bodyRef={bodyRef}
      source={{
        kind: "native",
        liveItems: new Map([[timelineItemKey(last), last.item]]),
        queries: {
          latest: async () => snapshot,
          windowAround: async (request) => {
            const hit =
              "turnItemId" in request
                ? items.find((row) => row.turnItemId === request.turnItemId)
                : undefined;
            return { ...snapshot, targetDisplayOrder: hit?.displayOrder ?? last.displayOrder };
          },
        },
      }}
      readState={{
        conversationId,
        conversationKind: target.kind,
        cursor,
        firstUnreadAnchor: null,
        unreadCount: 0,
        version: Revision.make(1),
        lastDeviceSource: null,
        markedAt: null,
        updatedAt: createdAt,
      }}
      dispatch={async () => {
        throw new Error("Lab timelines have no command transport");
      }}
      requestId={() => randomUUID()}
      renderHeader={() => header}
      renderRichContentSlot={
        activity || forkLink
          ? (item) => (item.turnItemId === prompt?.turnItemId ? activity : forkLink?.(item))
          : undefined
      }
      renderComposer={composer ? () => composer : undefined}
      renderBranchRail={(controls) => (
        <>
          {visible && forkLink && <RevealOrigin controls={controls} />}
          <ConversationBranchHistory
            conversationId={conversationId}
            ruler={controls.ruler}
            loadedItems={controls.items}
            visibleDisplayOrderRange={controls.visibleDisplayOrderRange}
            atLatest={!controls.isViewingHistory}
            assistantAuthorLabel={target.targetLabel}
            timelineRef={bodyRef}
            onJumpToTurnItem={(request) => {
              if ("turnItemId" in request)
                controls.openAnchor(
                  { bindingId: request.bindingId, turnItemId: request.turnItemId },
                  { revealLoaded: true },
                );
            }}
          />
        </>
      )}
    />
  );
}
