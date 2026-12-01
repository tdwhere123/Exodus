import "./history.css";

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
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { cn } from "~/ui/cn";
import { observeResize } from "~/ui/dom/observeResize";
import { ArrowDown, Check, MagnifyingGlass, PencilSimple, Plus, Tag, Trash, X } from "~/ui/icons";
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

function resolveChapterCreationContext(
  explicitTarget: ChapterMarkTargetContext | null | undefined,
  loadedItems: readonly TimelineWindowItem[],
): ChapterMarkTargetContext | null {
  if (explicitTarget) return explicitTarget;
  const latestMessage = [...loadedItems]
    .reverse()
    .find((item) => item.item.type === "user_message" || item.item.type === "assistant_message");
  if (!latestMessage) return null;
  const text =
    latestMessage.item.type === "user_message" || latestMessage.item.type === "assistant_message"
      ? latestMessage.item.text || latestMessage.textPreview
      : latestMessage.textPreview;
  return {
    bindingId: latestMessage.bindingId,
    turnItemId: latestMessage.turnItemId,
    anchoredAtIso: latestMessage.createdAt,
    excerptText: text,
  };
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
  isViewingHistory,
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
  onBackToLatest,
  onChapterCommand,
  onOpenSearch,
}: ConversationBranchHistoryProps) {
  const gt = useGT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [hostWidth, setHostWidth] = useState<number | null>(null);
  const [uncontrolledPopoverOpen, setUncontrolledPopoverOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [editingAnchorId, setEditingAnchorId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const popoverOpen =
    controlledPopoverOpen === undefined ? uncontrolledPopoverOpen : controlledPopoverOpen;
  const setPopoverOpen = (nextOpen: boolean) => {
    if (controlledPopoverOpen === undefined) setUncontrolledPopoverOpen(nextOpen);
    onPopoverOpenChange?.(nextOpen);
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors container width to hide rail chrome below 560px
  useEffect(() => {
    const host = hostRef?.current ?? rootRef.current?.parentElement;
    if (!host) return;
    setHostWidth(host.clientWidth);
    return observeResize(host, () => setHostWidth(host.clientWidth));
  }, [hostRef]);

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
  const showRailActions = loadedItems.length > 0;
  const creationContext = resolveChapterCreationContext(chapterTarget, loadedItems);
  const fallbackChapterTitle = gt("Chapter");
  const defaultTitlePreview = creationContext
    ? buildDefaultChapterTitle(
        creationContext.anchoredAtIso ?? "",
        creationContext.excerptText ?? "",
        { fallbackTitle: fallbackChapterTitle },
      )
    : gt("Chapter title");

  const handleCreateMark = (event: FormEvent<HTMLFormElement>) => {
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
    setNewTitle("");
    void onChapterCommand(envelope);
  };

  const handleRenameMark = (anchor: ChapterAnchor) => {
    if (!onChapterCommand) return;
    const envelope = renameChapterMarkCommand({
      requestId: createRequestId(),
      anchor,
      title: editingTitle,
    });
    if (!envelope) return;
    setEditingAnchorId(null);
    setEditingTitle("");
    void onChapterCommand(envelope);
  };

  const handleDeleteMark = (anchor: ChapterAnchor) => {
    if (!onChapterCommand) return;
    const envelope = deleteChapterMarkCommand({
      requestId: createRequestId(),
      anchor,
    });
    if (!envelope) return;
    if (editingAnchorId === anchor.anchorId) {
      setEditingAnchorId(null);
      setEditingTitle("");
    }
    void onChapterCommand(envelope);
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

  return (
    <div ref={rootRef} data-slot="conversation-branch-history" className={cn(className)}>
      <div data-slot="history-rail-frame" hidden={railHidden}>
        {showRailActions ? (
          <div data-slot="history-rail-actions">
            {onOpenSearch ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                data-slot="history-search-trigger"
                aria-label={gt("Search conversation")}
                onClick={onOpenSearch}
              >
                <MagnifyingGlass aria-hidden />
              </Button>
            ) : null}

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
              <PopoverPopup
                align="end"
                side="left"
                sideOffset={8}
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
                {onChapterCommand && creationContext ? (
                  <form data-slot="chapter-create-form" onSubmit={handleCreateMark}>
                    <Input
                      size="compact"
                      value={newTitle}
                      aria-label={gt("New chapter title")}
                      placeholder={defaultTitlePreview}
                      onChange={(event) => setNewTitle(event.target.value)}
                    />
                    <Button
                      type="submit"
                      size="icon-xs"
                      variant="secondary"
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
                                aria-label={gt("Rename chapter")}
                                onChange={(event) => setEditingTitle(event.target.value)}
                              />
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt("Save chapter title")}
                                onClick={() => handleRenameMark(anchor)}
                              >
                                <Check aria-hidden />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("Cancel rename")}
                                onClick={() => {
                                  setEditingAnchorId(null);
                                  setEditingTitle("");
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
                                      aria-label={gt("Rename chapter")}
                                      onClick={() => {
                                        setEditingAnchorId(anchor.anchorId);
                                        setEditingTitle(anchor.title);
                                      }}
                                    >
                                      <PencilSimple aria-hidden />
                                    </Button>
                                  ) : null}
                                  {permissions.canDelete ? (
                                    <Button
                                      size="icon-tiny"
                                      variant="ghost-destructive"
                                      aria-label={gt("Delete chapter")}
                                      onClick={() => handleDeleteMark(anchor)}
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
            </Popover>
          </div>
        ) : null}

        <div data-slot="history-rail-body">
          <SmartBranchRail
            items={projection.turns}
            activeBranchId={activeBranchId ?? projection.mainBranchId}
            visibleRange={resolvedVisibleRange}
            timelineRef={timelineRef}
            hostRef={hostRef}
            onSelectTurn={(turn) => {
              dispatchHistoryRailSelection(turn, projection, {
                ...(onJumpToAnchor ? { onJumpToAnchor } : {}),
                ...(onJumpToTurnItem ? { onJumpToTurnItem } : {}),
                ...(onSwitchForkLayer ? { onSwitchForkLayer } : {}),
              });
            }}
          />
        </div>
      </div>

      {isViewingHistory ? (
        <button
          type="button"
          data-slot="history-back-to-latest"
          data-ex-glass="dropdown"
          onClick={() => onBackToLatest?.()}
        >
          <ArrowDown aria-hidden size={14} />
          <span>
            <T>Back to latest</T>
          </span>
        </button>
      ) : null}
    </div>
  );
}
