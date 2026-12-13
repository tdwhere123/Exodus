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
import type { BindingId, ConversationId, TurnItemId } from "@exodus/contracts/protocol/identity";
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
  Tag,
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
  items,
  selectedTurn,
  onSelect,
}: {
  readonly items: readonly TimelineWindowItem[];
  readonly selectedTurn: TimelineWindowItem | null;
  readonly onSelect: (item: TimelineWindowItem) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const turns = items
    .filter((item) => committedTurn(item) !== null)
    .toSorted((a, b) => a.displayOrder - b.displayOrder);
  if (turns.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            data-slot="history-turn-trigger"
            aria-label={gt("Select turn")}
          />
        }
      >
        <ListBullets aria-hidden />
      </PopoverTrigger>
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
        <ul data-slot="chapter-list">
          {turns.map((item, index) => (
            <li
              key={JSON.stringify([item.bindingId, item.turnItemId])}
              data-slot="chapter-list-item"
            >
              <button
                type="button"
                data-slot="chapter-jump-button"
                aria-pressed={
                  selectedTurn?.bindingId === item.bindingId &&
                  selectedTurn.turnItemId === item.turnItemId
                }
                onClick={() => {
                  onSelect(item);
                  setOpen(false);
                }}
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
    </Popover>
  );
}

export interface ChapterMarkTargetContext {
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId | null;
  readonly anchoredAtIso?: string;
  readonly excerptText?: string;
}

export function useConversationChapterMarkState(enabled = true) {
  const [chapterTarget, setChapterTarget] = useState<ChapterMarkTargetContext | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const onMarkChapterHere = enabled
    ? (item: TimelineWindowItem) => {
        setChapterTarget({
          bindingId: item.bindingId,
          turnItemId: item.turnItemId,
          anchoredAtIso: item.createdAt,
          excerptText: item.textPreview,
        });
        setPopoverOpen(true);
      }
    : undefined;

  return {
    chapterTarget,
    popoverOpen,
    onPopoverOpenChange: setPopoverOpen,
    onMarkChapterHere,
  };
}

export interface ConversationBranchHistoryProps {
  readonly conversationId: ConversationId;
  readonly activeBranchId?: string;
  readonly ruler: TimelineRulerResponse | null;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly projectionState?: DomainProjectionState | null;
  readonly chapterAnchors?: readonly ChapterAnchorProjection[];
  readonly forkAnchors?: readonly ForkAnchorL1[];
  readonly visibleRange?: BranchRailVisibleRange | null;
  readonly visibleDisplayOrderRange?: { readonly start: number; readonly end: number } | null;
  readonly isViewingHistory: boolean;
  readonly chapterTarget?: ChapterMarkTargetContext | null;
  readonly popoverOpen?: boolean | undefined;
  readonly onPopoverOpenChange?: ((open: boolean) => void) | undefined;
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
  readonly onBackToLatest?: () => void;
  readonly onChapterCommand?: (envelope: ChapterMarkCommandEnvelope) => void | Promise<unknown>;
  readonly onOpenSearch?: () => void;
  readonly onForkFromHere?: ((item: TimelineWindowItem) => void) | undefined;
  readonly selectedTurn?: TimelineWindowItem | null;
  readonly onSelectCommittedTurn?: ((item: TimelineWindowItem) => void) | undefined;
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
  visibleRange,
  visibleDisplayOrderRange,
  isViewingHistory: _isViewingHistory,
  chapterTarget,
  popoverOpen: controlledPopoverOpen,
  onPopoverOpenChange,
  userAuthorLabel,
  assistantAuthorLabel,
  timelineRef,
  hostRef,
  className,
  createRequestId = defaultCreateRequestId,
  onJumpToAnchor,
  onJumpToTurnItem,
  onSwitchForkLayer,
  onBackToLatest: _onBackToLatest,
  onChapterCommand,
  onForkFromHere,
  selectedTurn = null,
  onSelectCommittedTurn,
}: ConversationBranchHistoryProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const rootRef = useRef<HTMLDivElement>(null);
  const [hostWidth, setHostWidth] = useState<number | null>(null);
  const [uncontrolledPopoverOpen, setUncontrolledPopoverOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [editingAnchorId, setEditingAnchorId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [selectedForkItem, setSelectedForkItem] = useState<TimelineWindowItem | null>(null);
  const [chapterBusy, setChapterBusy] = useState(false);
  const popoverOpen =
    controlledPopoverOpen === undefined ? uncontrolledPopoverOpen : controlledPopoverOpen;
  const setPopoverOpen = (nextOpen: boolean) => {
    if (!nextOpen) setChapterError(null);
    if (controlledPopoverOpen === undefined) setUncontrolledPopoverOpen(nextOpen);
    onPopoverOpenChange?.(nextOpen);
  };

  const readingPaneRef = hostRef ?? timelineRef;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors the reading pane width to hide rail chrome below 560px
  useEffect(() => {
    const host = readingPaneRef?.current ?? rootRef.current?.parentElement;
    if (!host) return;
    setHostWidth(host.clientWidth);
    return observeResize(host, () => setHostWidth(host.clientWidth));
  }, [readingPaneRef]);

  const projection = projectConversationBranchHistory({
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

  const resolvedVisibleRange =
    visibleRange ??
    resolveVisibleRailRangeForDisplayOrder(projection, visibleDisplayOrderRange ?? null);
  const railHidden = hostWidth !== null && hostWidth < HIDE_BELOW_HOST_WIDTH;
  const showChapters = projection.chapterAnchors.length > 0 || !!onChapterCommand;
  const canSelectTurn = !!(onSelectCommittedTurn || onChapterCommand || onForkFromHere);
  const selectedChapterItem = committedTurn(selectedTurn) ?? committedTurn(selectedForkItem);
  const selectTurn = (item: TimelineWindowItem) => {
    if (!committedTurn(item)) return;
    setSelectedForkItem(item);
    onSelectCommittedTurn?.(item);
  };
  const creationContext =
    chapterTarget ??
    (selectedChapterItem
      ? {
          bindingId: selectedChapterItem.bindingId,
          turnItemId: selectedChapterItem.turnItemId,
          anchoredAtIso: selectedChapterItem.createdAt,
          excerptText: selectedChapterItem.textPreview,
        }
      : null);
  const forkTarget = canSelectTurn ? selectedChapterItem : null;
  const fallbackChapterTitle = gt("Chapter");
  const defaultTitlePreview = creationContext
    ? buildDefaultChapterTitle(
        creationContext.anchoredAtIso ?? "",
        creationContext.excerptText ?? "",
        { fallbackTitle: fallbackChapterTitle },
      )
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
    if (!creationContext || !onChapterCommand) return;
    const envelope = createChapterMarkCommand({
      requestId: createRequestId(),
      conversationId,
      bindingId: creationContext.bindingId,
      turnItemId: creationContext.turnItemId,
      title: newTitle,
      fallbackTitle: fallbackChapterTitle,
      ...(creationContext.anchoredAtIso === undefined
        ? {}
        : { anchoredAtIso: creationContext.anchoredAtIso }),
      ...(creationContext.excerptText === undefined
        ? {}
        : { excerptText: creationContext.excerptText }),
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
      anchor={railHidden ? (timelineRef ?? rootRef) : undefined}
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
      {onChapterCommand && !creationContext ? (
        <p data-slot="chapter-create-hint">
          <T>Select a committed turn to mark a chapter.</T>
        </p>
      ) : null}
      {onChapterCommand && creationContext ? (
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
      <div data-slot="history-rail-frame" hidden={railHidden}>
        {loadedItems.length > 0 && (showChapters || forkTarget) ? (
          <div data-slot="history-rail-actions">
            {onForkFromHere && forkTarget ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                data-slot="history-fork-trigger"
                aria-label={gt("Fork from here")}
                onClick={() => onForkFromHere(forkTarget)}
              >
                <GitFork aria-hidden />
              </Button>
            ) : null}
            {forkTarget ? (
              <span data-slot="history-action-target">{forkTarget.textPreview}</span>
            ) : null}

            {!railHidden && showChapters ? (
              <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      data-slot="chapter-popover-trigger"
                      aria-label={gt("Chapter marks")}
                    />
                  }
                >
                  <Tag aria-hidden />
                </PopoverTrigger>
                {chapterPopoverContent}
              </Popover>
            ) : null}
          </div>
        ) : null}

        <div data-slot="history-rail-body">
          <SmartBranchRail
            items={projection.turns}
            activeBranchId={activeBranchId ?? projection.mainBranchId}
            visibleRange={resolvedVisibleRange}
            timelineRef={timelineRef}
            hostRef={readingPaneRef}
            onSelectTurn={(turn) => {
              const target = projection.targetsByTurnId.get(turn.id);
              if (target?.kind === "turn_item") {
                const item = loadedItems.find(
                  (candidate) =>
                    candidate.turnItemId === target.turnItemId &&
                    candidate.bindingId === target.bindingId,
                );
                if (item) selectTurn(item);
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

      {railHidden && (canSelectTurn || showChapters) ? (
        <div data-slot="history-narrow-actions">
          {canSelectTurn && (
            <NarrowTurnPicker
              items={loadedItems}
              selectedTurn={selectedChapterItem}
              onSelect={selectTurn}
            />
          )}
          {onForkFromHere && forkTarget ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              data-slot="history-fork-trigger"
              data-narrow=""
              aria-label={gt("Fork from here")}
              onClick={() => onForkFromHere(forkTarget)}
            >
              <GitFork aria-hidden />
            </Button>
          ) : null}
          {forkTarget ? (
            <span data-slot="history-action-target" data-narrow="">
              {forkTarget.textPreview}
            </span>
          ) : null}
          {showChapters && (
            <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
              <PopoverTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    data-slot="chapter-popover-trigger"
                    data-narrow=""
                    aria-label={gt("Chapter marks")}
                  />
                }
              >
                <Tag aria-hidden />
              </PopoverTrigger>
              {chapterPopoverContent}
            </Popover>
          )}
        </div>
      ) : null}
    </div>
  );
}
