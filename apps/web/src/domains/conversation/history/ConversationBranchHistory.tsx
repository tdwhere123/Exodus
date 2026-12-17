import { useConversationClock } from "./useConversationClock";
import { SelectedMessageActions } from "./SelectedMessageActions";
import "./history.css";

import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  ChapterAnchor,
  ChapterAnchorProjection,
  ForkAnchorL1,
  TimelineRulerResponse,
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { randomUUID } from "~/host/identity/clientIds";
import { cn } from "~/ui/cn";
import { observeResize } from "~/ui/dom/observeResize";
import {
  Check,
  GitFork,
  ListBullets,
  PencilSimple,
  Plus,
  Trash,
  WarningCircle,
  X,
} from "~/ui/icons";
import { toastManager } from "~/ui/layout/toast";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

import { SmartBranchRail, type BranchRailVisibleRange } from "../branch-rail/SmartBranchRail";
import {
  buildDefaultChapterTitle,
  historyTurnTarget,
  buildWindowAroundAnchorRequest,
  createChapterMarkCommand,
  deleteChapterMarkCommand,
  dispatchHistoryRailSelection,
  projectConversationBranchHistory,
  renameChapterMarkCommand,
  resolveChapterAnchorActions,
  resolveVisibleRailRangeForDisplayOrder,
  type ChapterMarkCommandEnvelope,
  type HistoryRailAnchorTarget,
  type HistoryRailBucketTarget,
  type HistoryRailTurnItemTarget,
} from "./historyProjection";

const HIDE_BELOW_HOST_WIDTH = 560;

function committedTurn(item: TimelineWindowItem | null | undefined): TimelineWindowItem | null {
  return item &&
    item.runId !== null &&
    item.item.status === "completed" &&
    (item.item.type === "user_message" ||
      (item.item.type === "assistant_message" && !item.item.streaming))
    ? item
    : null;
}

function NarrowTurnPicker({
  turns,
  selectedTurn,
  onChapters,
  onSelect,
}: {
  readonly turns: readonly TimelineWindowItem[];
  readonly onChapters: (() => void) | undefined;
  readonly selectedTurn: TimelineWindowItem | null;
  readonly onSelect: (item: TimelineWindowItem) => void;
}) {
  const gt = useGT();
  return (
    <PopoverPopup
      side="bottom"
      align="end"
      width="md"
      padding="compact"
      data-slot="history-turn-picker"
      data-ex-glass="dropdown"
    >
      <PopoverTitle>
        <T>Select turn</T>
      </PopoverTitle>
      {onChapters && (
        <Button variant="ghost" size="xs" onClick={onChapters}>
          {gt("Chapter marks")}
        </Button>
      )}
      <ul data-slot="chapter-list">
        {turns.map((item, index) => (
          <li key={JSON.stringify([item.bindingId, item.turnItemId])} data-slot="chapter-list-item">
            <button
              type="button"
              data-slot="chapter-jump-button"
              aria-pressed={
                selectedTurn?.bindingId === item.bindingId &&
                selectedTurn.turnItemId === item.turnItemId
              }
              onClick={() => onSelect(item)}
            >
              <span>{index + 1}. </span>
              <span>
                {item.item.type === "user_message" ? gt("You") : gt("Assistant")}
                {": "}
              </span>
              <span data-slot="chapter-jump-title">{item.textPreview}</span>
            </button>
          </li>
        ))}
      </ul>
    </PopoverPopup>
  );
}

export interface ConversationBranchHistoryProps {
  readonly conversationId: ConversationId;
  readonly activeBranchId?: string;
  readonly ruler: TimelineRulerResponse | null;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly projectionState?: DomainProjectionState | null;
  readonly chapterAnchors?: readonly ChapterAnchorProjection[];
  readonly forkAnchors?: readonly ForkAnchorL1[];
  readonly page?: { readonly hasOlder: boolean; readonly hasNewer: boolean } | undefined;
  readonly atLatest?: boolean;
  readonly visibleRange?: BranchRailVisibleRange | null;
  readonly visibleDisplayOrderRange?: { readonly start: number; readonly end: number } | null;
  readonly userAuthorLabel?: string;
  readonly assistantAuthorLabel?: string;
  readonly timelineRef?: RefObject<HTMLElement | null> | undefined;
  readonly hostRef?: RefObject<HTMLElement | null> | undefined;
  readonly className?: string | undefined;
  readonly createRequestId?: () => string;
  readonly onJumpToAnchor?: (
    request: TimelineWindowAroundRequest,
    target: HistoryRailAnchorTarget | HistoryRailBucketTarget,
  ) => void;
  readonly onJumpToTurnItem?: (
    request: TimelineWindowAroundRequest,
    target: HistoryRailTurnItemTarget | HistoryRailBucketTarget,
  ) => void;
  readonly onSwitchForkLayer?: (forkConversationId: ConversationId, anchor: ForkAnchorL1) => void;
  readonly onChapterCommand?: (envelope: ChapterMarkCommandEnvelope) => void | Promise<unknown>;
  readonly onForkFromHere?: ((item: TimelineWindowItem) => void) | undefined;
  readonly selectedTurn?: TimelineWindowItem | null;
  readonly onSelectCommittedTurn?: ((item: TimelineWindowItem | null) => void) | undefined;
}

let fallbackRequestCounter = 0;

function defaultCreateRequestId(): string {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.getRandomValues === "function"
  ) {
    return randomUUID();
  }
  fallbackRequestCounter += 1;
  return `chapter-req-${fallbackRequestCounter}`;
}

function extractChapterCommandFailure(
  raw: unknown,
  resolveMessage: ReturnType<typeof useMessages>,
  fallback: string,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "object") {
    if ("_tag" in raw && raw._tag === "Failure" && "cause" in raw) {
      const squashed = Cause.squash(raw.cause as Cause.Cause<unknown>);
      return errorDisplayMessage(squashed, resolveMessage) ?? fallback;
    }
    if ("_tag" in raw && raw._tag === "Success" && "value" in raw) {
      return extractChapterCommandFailure(raw.value, resolveMessage, fallback);
    }
    if ("outcome" in raw && typeof raw.outcome === "object" && raw.outcome !== null) {
      const outcome = raw.outcome as { readonly kind?: unknown; readonly error?: unknown };
      if (outcome.kind === "error") {
        return errorDisplayMessage(outcome.error, resolveMessage) ?? fallback;
      }
    }
    if ("ok" in raw && raw.ok === false) {
      const err = raw as { readonly error?: unknown; readonly message?: unknown };
      if (typeof err.message === "string" && err.message.trim().length > 0) return err.message;
      if (typeof err.error === "string" && err.error.trim().length > 0) return err.error;
      return fallback;
    }
  }
  return null;
}

export function ConversationBranchHistory({
  conversationId,
  activeBranchId,
  ruler,
  loadedItems,
  projectionState,
  chapterAnchors,
  forkAnchors,
  page,
  atLatest,
  visibleRange,
  visibleDisplayOrderRange,
  userAuthorLabel,
  assistantAuthorLabel,
  timelineRef,
  hostRef,
  className,
  createRequestId = defaultCreateRequestId,
  onJumpToAnchor,
  onJumpToTurnItem,
  onSwitchForkLayer,
  onChapterCommand,
  onForkFromHere,
  selectedTurn = null,
  onSelectCommittedTurn,
}: ConversationBranchHistoryProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const rootRef = useRef<HTMLDivElement>(null);
  const [hostWidth, setHostWidth] = useState<number | null>(null);
  const [popoverOpen, setOpen] = useState(false);
  const [choosingTurn, setChoosingTurn] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [editingAnchorId, setEditingAnchorId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [chapterBusy, setChapterBusy] = useState(false);
  const setPopoverOpen = (nextOpen: boolean) => {
    if (!nextOpen) setChapterError(null);
    setOpen(nextOpen);
  };

  const readingPaneRef = hostRef ?? timelineRef;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors the reading pane width to hide rail chrome below 560px
  useEffect(() => {
    const host = readingPaneRef?.current ?? rootRef.current?.parentElement;
    if (!host) return;
    setHostWidth(host.clientWidth);
    return observeResize(host, () => setHostWidth(host.clientWidth));
  }, [readingPaneRef]);

  const clock = useConversationClock();
  const projection = projectConversationBranchHistory({
    ...clock,
    conversationId,
    ruler,
    loadedItems,
    ...(projectionState === undefined ? {} : { projectionState }),
    ...(chapterAnchors === undefined ? {} : { chapterAnchors }),
    ...(forkAnchors === undefined ? {} : { forkAnchors }),
    userAuthorLabel: userAuthorLabel ?? gt("You"),
    assistantAuthorLabel: assistantAuthorLabel ?? gt("Assistant"),
    segmentLabelFallback: gt("New segment"),
    bucketLabelPrefix: gt("History"),
  });

  const lastMain = projection.turns.findLastIndex(
    (turn) => turn.branchId === projection.mainBranchId,
  );
  const resolvedVisibleRange =
    visibleRange ??
    (atLatest && lastMain >= 0
      ? { start: lastMain, end: lastMain }
      : resolveVisibleRailRangeForDisplayOrder(projection, visibleDisplayOrderRange ?? null));
  // Unloaded pages can already be represented by a whole-history ruler bucket.
  const firstTarget = projection.targetsByTurnId.get(projection.turns[0]?.id ?? "");
  const lastTarget = projection.targetsByTurnId.get(projection.turns[lastMain]?.id ?? "");
  const hasEarlier = Boolean(
    page?.hasOlder &&
    !(firstTarget?.kind === "ruler_bucket" && firstTarget.bucket.startOffset === 0),
  );
  const hasLater = Boolean(
    page?.hasNewer && !(lastTarget?.kind === "ruler_bucket" && lastTarget.bucket.endOffset === 1),
  );
  const railHidden = hostWidth !== null && hostWidth < HIDE_BELOW_HOST_WIDTH;
  const showChapters = projection.chapterAnchors.length > 0 || !!onChapterCommand;
  // Keep the selection, not the closure state from when a user message was first picked.
  const selected = committedTurn(
    selectedTurn &&
      loadedItems.find(
        (item) =>
          item.turnItemId === selectedTurn.turnItemId &&
          item.bindingId === selectedTurn.bindingId &&
          item.bindingGeneration === selectedTurn.bindingGeneration,
      ),
  );
  const selectTurn = (item: TimelineWindowItem) => {
    if (!committedTurn(item)) return;
    if (selected !== item) setNewTitle("");
    onSelectCommittedTurn?.(item);
  };
  const turns =
    railHidden && onSelectCommittedTurn
      ? loadedItems
          .filter((item) => committedTurn(item) !== null)
          .toSorted((a, b) => a.displayOrder - b.displayOrder)
      : [];
  const showPicker = railHidden && (turns.length > 0 || projection.chapterAnchors.length > 0);
  const selectionActions =
    selected && (onForkFromHere || showChapters) ? (
      <div data-slot="history-selection-actions">
        {onForkFromHere && (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            data-slot="history-fork-trigger"
            aria-label={gt("Fork from here")}
            onClick={() => onForkFromHere(selected)}
          >
            <GitFork aria-hidden />
          </Button>
        )}
        {showChapters && (
          <PopoverTrigger
            render={
              <Button size="xs" variant="ghost-muted" data-slot="chapter-selection-trigger" />
            }
            onClick={() => setChoosingTurn(false)}
          >
            {gt("Chapter marks")}
          </PopoverTrigger>
        )}
        {onSelectCommittedTurn && (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Close")}
            onClick={() => {
              const origin = rootRef.current?.querySelector<HTMLElement>(
                railHidden
                  ? '[data-slot="history-turn-trigger"]'
                  : '[data-branch-node][tabindex="0"]',
              );
              onSelectCommittedTurn(null);
              origin?.focus({ preventScroll: true });
            }}
          >
            <X aria-hidden />
          </Button>
        )}
      </div>
    ) : null;
  const fallbackChapterTitle = gt("Chapter");
  const defaultTitlePreview = selected
    ? buildDefaultChapterTitle(selected.createdAt, selected.textPreview, {
        fallbackTitle: fallbackChapterTitle,
      })
    : gt("Chapter title");

  const runChapterCommand = async (
    envelope: ChapterMarkCommandEnvelope,
    fallbackError: string,
  ): Promise<boolean> => {
    if (!onChapterCommand || chapterBusy) return false;
    setChapterBusy(true);
    setChapterError(null);
    return withUiCleanup(
      async () => {
        try {
          const rawResult = await onChapterCommand(envelope);
          const failure = extractChapterCommandFailure(rawResult, resolveMessage, fallbackError);
          if (failure !== null) {
            setChapterError(failure);
            toastManager.add({ type: "error", title: fallbackError, description: failure });
            return false;
          }
          return true;
        } catch (error) {
          const failure =
            error instanceof Error && error.message.trim().length > 0
              ? error.message
              : fallbackError;
          setChapterError(failure);
          toastManager.add({ type: "error", title: fallbackError, description: failure });
          return false;
        }
      },
      () => {
        setChapterBusy(false);
      },
    );
  };

  const handleCreateMark = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || !onChapterCommand) return;
    const envelope = createChapterMarkCommand({
      requestId: createRequestId(),
      conversationId,
      bindingId: selected.bindingId,
      turnItemId: selected.turnItemId,
      title: newTitle,
      fallbackTitle: fallbackChapterTitle,
      anchoredAtIso: selected.createdAt,
      excerptText: selected.textPreview,
    });
    if (!envelope) return;
    const ok = await runChapterCommand(envelope, gt("Could not save chapter mark."));
    if (ok) setNewTitle("");
  };

  const handleRenameMark = async (anchor: ChapterAnchor) => {
    if (!onChapterCommand) return;
    const envelope = renameChapterMarkCommand({
      requestId: createRequestId(),
      anchor,
      title: editingTitle,
    });
    if (!envelope) return;
    const ok = await runChapterCommand(envelope, gt("Could not rename chapter mark."));
    if (ok) {
      setEditingAnchorId(null);
      setEditingTitle("");
    }
  };

  const handleDeleteMark = async (anchor: ChapterAnchor) => {
    if (!onChapterCommand) return;
    const envelope = deleteChapterMarkCommand({
      requestId: createRequestId(),
      anchor,
    });
    if (!envelope) return;
    const ok = await runChapterCommand(envelope, gt("Could not delete chapter mark."));
    if (ok && editingAnchorId === anchor.anchorId) {
      setEditingAnchorId(null);
      setEditingTitle("");
    }
  };

  const handleJumpChapter = (anchor: ChapterAnchor) => {
    const request = buildWindowAroundAnchorRequest({
      conversationId,
      anchorId: anchor.anchorId,
    });
    onJumpToAnchor?.(request, {
      kind: "chapter_anchor",
      conversationId,
      anchor,
      displayOrder: anchor.displayOrder,
      request,
    });
    setPopoverOpen(false);
  };

  const chapterPopoverContent = (
    <PopoverPopup
      align="end"
      side={railHidden ? "bottom" : "left"}
      sideOffset={8}
      anchor={selected || railHidden ? undefined : rootRef}
      collisionAvoidance={{ side: "flip", align: "shift" }}
      width="md"
      padding="compact"
      data-slot="chapter-popover"
      data-ex-glass="dropdown"
    >
      <div data-slot="chapter-popover-header">
        <PopoverTitle>
          <T>Chapters</T>
        </PopoverTitle>
      </div>
      {chapterError !== null ? (
        <div data-slot="chapter-error" role="alert">
          <WarningCircle size={13} aria-hidden="true" />
          <span>{chapterError}</span>
        </div>
      ) : null}
      {onChapterCommand && !selected ? (
        <p data-slot="chapter-create-hint">
          <T>Select a committed turn to mark a chapter.</T>
        </p>
      ) : null}
      {onChapterCommand && selected ? (
        <form data-slot="chapter-create-form" onSubmit={(event) => void handleCreateMark(event)}>
          <Input
            size="compact"
            value={newTitle}
            disabled={chapterBusy}
            aria-label={gt("New chapter title")}
            placeholder={defaultTitlePreview}
            onChange={(event) => {
              setNewTitle(event.target.value);
              if (chapterError) setChapterError(null);
            }}
          />
          <Button
            type="submit"
            size="icon-xs"
            variant="secondary"
            disabled={chapterBusy}
            aria-label={gt("Add chapter mark")}
          >
            <Plus aria-hidden />
          </Button>
        </form>
      ) : null}
      {projection.chapterAnchors.length === 0 ? (
        <p data-slot="chapter-empty">
          <T>No chapters marked yet.</T>
        </p>
      ) : (
        <ul data-slot="chapter-list">
          {projection.chapterAnchors.map((anchor) => {
            const permissions = resolveChapterAnchorActions(anchor);
            const isEditing = editingAnchorId === anchor.anchorId;
            return (
              <li key={anchor.anchorId} data-slot="chapter-list-item">
                {isEditing ? (
                  <>
                    <Input
                      size="compact"
                      value={editingTitle}
                      disabled={chapterBusy}
                      aria-label={gt("Rename chapter")}
                      onChange={(event) => {
                        setEditingTitle(event.target.value);
                        if (chapterError) setChapterError(null);
                      }}
                    />
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={chapterBusy}
                      aria-label={gt("Save chapter title")}
                      onClick={() => void handleRenameMark(anchor)}
                    >
                      <Check aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      disabled={chapterBusy}
                      aria-label={gt("Cancel rename")}
                      onClick={() => {
                        setEditingAnchorId(null);
                        setEditingTitle("");
                        setChapterError(null);
                      }}
                    >
                      <X aria-hidden />
                    </Button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      data-slot="chapter-jump-button"
                      onClick={() => handleJumpChapter(anchor)}
                    >
                      <span data-slot="chapter-jump-title">{anchor.title}</span>
                    </button>
                    {onChapterCommand ? (
                      <span data-slot="chapter-row-actions">
                        {permissions.canRename ? (
                          <Button
                            size="icon-tiny"
                            variant="ghost-muted"
                            disabled={chapterBusy}
                            aria-label={gt("Rename chapter")}
                            onClick={() => {
                              setEditingAnchorId(anchor.anchorId);
                              setEditingTitle(anchor.title);
                              setChapterError(null);
                            }}
                          >
                            <PencilSimple aria-hidden />
                          </Button>
                        ) : null}
                        {permissions.canDelete ? (
                          <Button
                            size="icon-tiny"
                            variant="ghost-destructive"
                            disabled={chapterBusy}
                            aria-label={gt("Delete chapter")}
                            onClick={() => void handleDeleteMark(anchor)}
                          >
                            <Trash aria-hidden />
                          </Button>
                        ) : null}
                      </span>
                    ) : null}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </PopoverPopup>
  );

  return (
    <div ref={rootRef} data-slot="conversation-branch-history" className={cn(className)}>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        {showPicker ? (
          <div data-slot="history-narrow-actions">
            <PopoverTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  data-slot="history-turn-trigger"
                  aria-label={gt("Select turn")}
                />
              }
              onClick={() => setChoosingTurn(turns.length > 0)}
            >
              <ListBullets aria-hidden />
            </PopoverTrigger>
          </div>
        ) : null}
        {selectionActions && <SelectedMessageActions>{selectionActions}</SelectedMessageActions>}
        {choosingTurn && showPicker && turns.length > 0 ? (
          <NarrowTurnPicker
            turns={turns}
            selectedTurn={selected}
            onChapters={showChapters ? () => setChoosingTurn(false) : undefined}
            onSelect={(item) => {
              selectTurn(item);
              setPopoverOpen(false);
              const target = historyTurnTarget(conversationId, item);
              onJumpToTurnItem?.(target.request, target);
            }}
          />
        ) : (
          chapterPopoverContent
        )}
      </Popover>
      <div data-slot="history-rail-frame" hidden={railHidden}>
        <div data-slot="history-rail-body">
          <SmartBranchRail
            items={projection.turns}
            activeBranchId={activeBranchId ?? projection.mainBranchId}
            visibleRange={resolvedVisibleRange}
            hasEarlier={hasEarlier}
            hasLater={hasLater}
            timelineRef={timelineRef}
            hidden={railHidden}
            onSelectTurn={(turn) => {
              const target = projection.targetsByTurnId.get(turn.id);
              const item =
                target?.kind === "turn_item"
                  ? committedTurn(
                      loadedItems.find(
                        (candidate) =>
                          candidate.turnItemId === target.turnItemId &&
                          candidate.bindingId === target.bindingId,
                      ),
                    )
                  : null;
              if (item && onSelectCommittedTurn) {
                selectTurn(item);
              } else if (
                target?.kind === "chapter_anchor" ||
                (target && "chapterAnchor" in target && target.chapterAnchor)
              ) {
                // A chapter outside the loaded window has no selectable turn yet.
                onSelectCommittedTurn?.(null);
                setChoosingTurn(false);
                setPopoverOpen(true);
              }
              dispatchHistoryRailSelection(turn, projection, {
                ...(onJumpToAnchor ? { onJumpToAnchor } : {}),
                ...(onJumpToTurnItem ? { onJumpToTurnItem } : {}),
                ...(onSwitchForkLayer ? { onSwitchForkLayer } : {}),
              });
            }}
          />
        </div>
      </div>
    </div>
  );
}
