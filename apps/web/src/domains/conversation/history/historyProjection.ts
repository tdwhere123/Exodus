import {
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  selectChapterAnchorsForConversation,
  selectForkCutPointAnchors,
  selectRulerBucketAtOffset,
} from "@exodus/client-runtime/conversation/timeline";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  ChapterAnchor,
  ChapterAnchorProjection,
  ForkAnchorL1,
  TimelineAnchorL1,
  TimelineRulerBucket,
  TimelineRulerResponse,
  TimelineWindowAroundRequest,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type {
  AnchorId,
  BindingId,
  ConversationId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";

import type {
  BranchRailRole,
  BranchRailTurn,
  BranchRailVisibleRange,
} from "../branch-rail/SmartBranchRail";
import { formatIsoPart } from "./chapterCommands";
import { liveForkCutAnchors } from "./liveForkCutAnchors";

export {
  buildDefaultChapterTitle,
  createChapterMarkCommand,
  deleteChapterMarkCommand,
  renameChapterMarkCommand,
  resolveChapterAnchorActions,
  type ChapterAnchorActionPermissions,
  type ChapterMarkCommandEnvelope,
} from "./chapterCommands";

export { makeTimelineWindowAroundAnchorRequest as buildWindowAroundAnchorRequest };

export interface HistoryRailTurnItemTarget {
  readonly kind: "turn_item";
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId;
  readonly displayOrder: number;
  readonly anchorId: AnchorId | null;
  readonly chapterAnchor: ChapterAnchor | null;
  readonly request: TimelineWindowAroundRequest;
}

export interface HistoryRailBucketTarget {
  readonly kind: "ruler_bucket";
  readonly conversationId: ConversationId;
  readonly bucket: TimelineRulerBucket;
  readonly displayOrder: number;
  readonly anchorId: AnchorId | null;
  readonly chapterAnchor: ChapterAnchor | null;
  readonly request: TimelineWindowAroundRequest;
}

export interface HistoryRailAnchorTarget {
  readonly kind: "chapter_anchor";
  readonly conversationId: ConversationId;
  readonly anchor: ChapterAnchor;
  readonly displayOrder: number;
  readonly request: TimelineWindowAroundRequest;
}

export interface HistoryRailForkTarget {
  readonly kind: "fork_branch";
  readonly conversationId: ConversationId;
  readonly forkConversationId: ConversationId;
  readonly anchor: ForkAnchorL1;
  readonly displayOrder: number;
}

export type HistoryRailNodeTarget =
  | HistoryRailTurnItemTarget
  | HistoryRailBucketTarget
  | HistoryRailAnchorTarget
  | HistoryRailForkTarget;

export interface ConversationHistoryProjectionInput {
  readonly conversationId: ConversationId;
  readonly ruler: TimelineRulerResponse | null;
  readonly loadedItems: readonly TimelineWindowItem[];
  readonly projectionState?: DomainProjectionState | null;
  readonly chapterAnchors?: readonly ChapterAnchorProjection[];
  readonly forkAnchors?: readonly ForkAnchorL1[];
  readonly userAuthorLabel?: string;
  readonly assistantAuthorLabel?: string;
  readonly segmentLabelFallback?: string;
  readonly bucketLabelPrefix?: string;
  readonly beforeCount?: number;
  readonly afterCount?: number;
  readonly locale?: string;
  readonly hourCycle?: Intl.DateTimeFormatOptions["hourCycle"];
  readonly timeZone?: string;
}

export interface ConversationHistoryProjection {
  readonly mainBranchId: string;
  readonly turns: readonly BranchRailTurn[];
  readonly chapterAnchors: readonly ChapterAnchorProjection[];
  readonly forkAnchors: readonly ForkAnchorL1[];
  readonly targetsByTurnId: ReadonlyMap<string, HistoryRailNodeTarget>;
  readonly displayOrderByTurnId: ReadonlyMap<string, number>;
}

export interface HistoryRailSelectionHandlers {
  readonly onJumpToAnchor?: (
    request: TimelineWindowAroundRequest,
    target: HistoryRailAnchorTarget | HistoryRailBucketTarget,
  ) => void;
  readonly onJumpToTurnItem?: (
    request: TimelineWindowAroundRequest,
    target: HistoryRailTurnItemTarget | HistoryRailBucketTarget,
  ) => void;
  readonly onSwitchForkLayer?: (forkConversationId: ConversationId, anchor: ForkAnchorL1) => void;
}

interface MainTrackDraft {
  readonly bindingId: BindingId | null;
  readonly id: string;
  readonly role: BranchRailRole;
  readonly displayOrder: number;
  readonly markdown: string;
  readonly authorLabel: string;
  readonly timestamp: string;
  readonly turnItemId: TurnItemId | null;
  readonly minDisplayOrder: number;
  readonly maxDisplayOrder: number;
  landmark: { readonly kind: "chapter" | "segment"; readonly label: string } | undefined;
  chapterAnchor: ChapterAnchor | null;
  target: HistoryRailTurnItemTarget | HistoryRailBucketTarget | HistoryRailAnchorTarget;
}

interface WindowCountOptions {
  readonly beforeCount?: number;
  readonly afterCount?: number;
}

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
};

const formatRailTime = (iso: string, input: ConversationHistoryProjectionInput) =>
  formatIsoPart(
    iso,
    { ...TIME_FORMAT, hourCycle: input.hourCycle },
    [11, 16],
    input.locale,
    input.timeZone,
  );

const isNonWorkerChapterAnchor = (anchor: TimelineAnchorL1): anchor is ChapterAnchor =>
  anchor.kind !== "worker_dispatch" &&
  anchor.kind !== "fork_cut_point" &&
  anchor.deletedAt === null;

type LoadedMessageWindowItem = TimelineWindowItem & {
  readonly item: Extract<
    TimelineWindowItem["item"],
    { readonly type: "user_message" | "assistant_message" }
  >;
};

const isConversationMessageItem = (item: TimelineWindowItem): item is LoadedMessageWindowItem =>
  item.item.type === "user_message" || item.item.type === "assistant_message";

function buildWindowAroundBucketRequest(
  conversationId: ConversationId,
  bucket: TimelineRulerBucket,
  options?: WindowCountOptions,
): TimelineWindowAroundRequest {
  const counts = {
    ...(options?.beforeCount === undefined ? {} : { beforeCount: options.beforeCount }),
    ...(options?.afterCount === undefined ? {} : { afterCount: options.afterCount }),
  };
  return bucket.representativeAnchorId !== null
    ? makeTimelineWindowAroundAnchorRequest({
        conversationId,
        anchorId: bucket.representativeAnchorId,
        ...counts,
      })
    : makeTimelineWindowAroundTurnItemRequest({
        conversationId,
        bindingId: bucket.representativeBindingId,
        turnItemId: bucket.representativeTurnItemId,
        ...counts,
      });
}

export function resolveRulerTargetAtOffset(
  ruler: TimelineRulerResponse,
  offset: number,
  options?: WindowCountOptions,
): { readonly bucket: TimelineRulerBucket; readonly request: TimelineWindowAroundRequest } | null {
  const bucket = selectRulerBucketAtOffset(ruler, offset);
  return bucket === null
    ? null
    : { bucket, request: buildWindowAroundBucketRequest(ruler.conversationId, bucket, options) };
}

function collectAnchors(input: ConversationHistoryProjectionInput) {
  const { conversationId } = input;
  const chaptersById = new Map<string, ChapterAnchorProjection>();
  const removedMarks = new Set<string>();
  const fromState = input.projectionState
    ? selectChapterAnchorsForConversation(input.projectionState, conversationId)
    : [];
  for (const anchor of [...fromState, ...(input.chapterAnchors ?? [])]) {
    if (anchor.conversationId === conversationId && anchor.deletedAt === null) {
      chaptersById.set(anchor.anchorId, anchor);
    }
  }
  for (const anchor of input.ruler?.anchors ?? []) {
    // A retained ruler can predate a deletion. The live projection owns manual marks.
    if (
      input.projectionState &&
      anchor.kind === "user_mark" &&
      !chaptersById.has(anchor.anchorId)
    ) {
      removedMarks.add(anchor.anchorId);
      continue;
    }
    if (anchor.conversationId === conversationId && isNonWorkerChapterAnchor(anchor)) {
      chaptersById.set(anchor.anchorId, chaptersById.get(anchor.anchorId) ?? anchor);
    }
  }
  const forksById = new Map<ConversationId, ForkAnchorL1>();
  const rulerForks = input.ruler ? selectForkCutPointAnchors(input.ruler.anchors) : [];
  for (const anchor of [...(input.forkAnchors ?? []), ...rulerForks]) {
    if (anchor.conversationId === conversationId) forksById.set(anchor.forkConversationId, anchor);
  }
  for (const anchor of liveForkCutAnchors(input, new Set(forksById.keys()))) {
    forksById.set(anchor.forkConversationId, anchor);
  }
  const byOrder = <T extends { displayOrder: number; anchoredAt: string; anchorId: string }>(
    a: T,
    b: T,
  ) =>
    a.displayOrder - b.displayOrder ||
    a.anchoredAt.localeCompare(b.anchoredAt) ||
    a.anchorId.localeCompare(b.anchorId);
  return {
    chapterAnchors: [...chaptersById.values()].toSorted(byOrder),
    removedMarks,
    forkAnchors: [...forksById.values()].toSorted(byOrder),
  };
}

function findMainDraftForOrder(
  drafts: readonly MainTrackDraft[],
  {
    bindingId,
    turnItemId,
    displayOrder,
  }: Pick<ChapterAnchorProjection, "bindingId" | "turnItemId" | "displayOrder">,
): MainTrackDraft | null {
  if (turnItemId !== null) {
    const exact = drafts.find(
      (draft) => draft.bindingId === bindingId && draft.turnItemId === turnItemId,
    );
    if (exact) return exact;
  }
  const containing = drafts.find(
    (d) => displayOrder >= d.minDisplayOrder && displayOrder <= d.maxDisplayOrder,
  );
  if (containing) return containing;
  let preceding: MainTrackDraft | null = null;
  for (const draft of drafts) {
    if (draft.displayOrder <= displayOrder) preceding = draft;
    else break;
  }
  return preceding ?? drafts[0] ?? null;
}

export function historyTurnTarget(
  conversationId: ConversationId,
  { bindingId, turnItemId, displayOrder }: TimelineWindowItem,
  options?: WindowCountOptions,
): HistoryRailTurnItemTarget {
  return {
    kind: "turn_item",
    conversationId,
    bindingId,
    turnItemId,
    displayOrder,
    anchorId: null,
    chapterAnchor: null,
    request: makeTimelineWindowAroundTurnItemRequest({
      conversationId,
      bindingId,
      turnItemId,
      ...options,
    }),
  };
}

function buildMainTrackDrafts(
  input: ConversationHistoryProjectionInput,
  removedMarks: ReadonlySet<string>,
  loadedMessages: readonly LoadedMessageWindowItem[],
  windowOptions: WindowCountOptions,
  labels: {
    readonly user: string;
    readonly assistant: string;
    readonly segment: string;
    readonly bucket: string;
  },
): MainTrackDraft[] {
  const { conversationId } = input;
  const loadedTurnIds = new Set(
    loadedMessages.map((item) => JSON.stringify([item.bindingId, item.turnItemId])),
  );
  let minLoaded = Number.POSITIVE_INFINITY;
  let maxLoaded = Number.NEGATIVE_INFINITY;
  for (const item of input.loadedItems) {
    minLoaded = Math.min(minLoaded, item.displayOrder);
    maxLoaded = Math.max(maxLoaded, item.displayOrder);
  }
  const drafts: MainTrackDraft[] = [];

  for (const original of input.ruler?.buckets ?? []) {
    const bucket =
      original.representativeAnchorId !== null && removedMarks.has(original.representativeAnchorId)
        ? { ...original, representativeAnchorId: null }
        : original;
    const overlaps =
      input.loadedItems.length > 0 &&
      bucket.endDisplayOrder >= minLoaded &&
      bucket.startDisplayOrder <= maxLoaded;
    if (
      overlaps &&
      (loadedTurnIds.has(
        JSON.stringify([bucket.representativeBindingId, bucket.representativeTurnItemId]),
      ) ||
        (bucket.startDisplayOrder >= minLoaded && bucket.endDisplayOrder <= maxLoaded))
    ) {
      continue;
    }
    const request = buildWindowAroundBucketRequest(conversationId, bucket, windowOptions);
    drafts.push({
      id: `bucket:${bucket.bucketIndex}:${bucket.representativeTurnItemId}`,
      bindingId: bucket.representativeBindingId,
      role: "assistant",
      displayOrder: bucket.startDisplayOrder,
      markdown: `${labels.bucket} #${bucket.bucketIndex + 1}`,
      authorLabel: labels.assistant,
      timestamp: "",
      turnItemId: bucket.representativeTurnItemId,
      minDisplayOrder: bucket.startDisplayOrder,
      maxDisplayOrder: bucket.endDisplayOrder,
      landmark: undefined,
      chapterAnchor: null,
      target: {
        kind: "ruler_bucket",
        conversationId,
        bucket,
        displayOrder: bucket.startDisplayOrder,
        anchorId: bucket.representativeAnchorId,
        chapterAnchor: null,
        request,
      },
    });
  }

  let previousBindingId: BindingId | null = null;
  for (const item of loadedMessages) {
    const role: BranchRailRole = item.item.type === "user_message" ? "user" : "assistant";
    const bindingSwitched = previousBindingId !== null && previousBindingId !== item.bindingId;
    previousBindingId = item.bindingId;
    drafts.push({
      id: `turn:${item.bindingId}:${item.turnItemId}`,
      bindingId: item.bindingId,
      role,
      displayOrder: item.displayOrder,
      markdown: item.item.text.trim() || item.textPreview,
      authorLabel: role === "user" ? labels.user : labels.assistant,
      timestamp: formatRailTime(item.createdAt, input),
      turnItemId: item.turnItemId,
      minDisplayOrder: item.displayOrder,
      maxDisplayOrder: item.displayOrder,
      landmark: bindingSwitched ? { kind: "segment", label: labels.segment } : undefined,
      chapterAnchor: null,
      target: historyTurnTarget(conversationId, item, windowOptions),
    });
  }

  return drafts.toSorted((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
}

function applyChapterAnchorsToDrafts(
  drafts: MainTrackDraft[],
  chapterAnchors: readonly ChapterAnchorProjection[],
  input: ConversationHistoryProjectionInput,
  windowOptions: WindowCountOptions,
  assistantLabel: string,
): void {
  for (const anchor of chapterAnchors) {
    const host = findMainDraftForOrder(drafts, anchor);
    const incoming = {
      kind: (anchor.kind === "user_mark" ? "chapter" : "segment") as "chapter" | "segment",
      label: anchor.title,
    };
    const needsOwnNode =
      host === null ||
      (anchor.kind === "user_mark" &&
        host.chapterAnchor !== null &&
        host.chapterAnchor.anchorId !== anchor.anchorId &&
        host.chapterAnchor.kind === "user_mark");
    if (needsOwnNode) {
      const request = makeTimelineWindowAroundAnchorRequest({
        conversationId: input.conversationId,
        anchorId: anchor.anchorId,
        ...windowOptions,
      });
      drafts.push({
        id: `anchor:${anchor.anchorId}`,
        role: "assistant",
        displayOrder: anchor.displayOrder,
        markdown: anchor.title,
        authorLabel: assistantLabel,
        timestamp: formatRailTime(anchor.anchoredAt, input),
        turnItemId: anchor.turnItemId,
        bindingId: anchor.bindingId,
        minDisplayOrder: anchor.displayOrder,
        maxDisplayOrder: anchor.displayOrder,
        landmark: incoming,
        chapterAnchor: anchor,
        target: {
          kind: "chapter_anchor",
          conversationId: input.conversationId,
          anchor,
          displayOrder: anchor.displayOrder,
          request,
        },
      });
    } else if (!(host.landmark?.kind === "chapter" && incoming.kind !== "chapter")) {
      host.landmark = incoming;
      host.chapterAnchor = anchor;
      if (host.target.kind === "ruler_bucket") {
        const request = makeTimelineWindowAroundAnchorRequest({
          conversationId: input.conversationId,
          anchorId: anchor.anchorId,
          ...windowOptions,
        });
        host.target = { ...host.target, anchorId: anchor.anchorId, chapterAnchor: anchor, request };
      } else if (host.target.kind === "turn_item") {
        host.target = { ...host.target, anchorId: anchor.anchorId, chapterAnchor: anchor };
      }
    }
  }
}

export function projectConversationBranchHistory(
  input: ConversationHistoryProjectionInput,
): ConversationHistoryProjection {
  const labels = {
    user: input.userAuthorLabel ?? "You",
    assistant: input.assistantAuthorLabel ?? "Assistant",
    segment: input.segmentLabelFallback ?? "New segment",
    bucket: input.bucketLabelPrefix ?? "History",
  };
  const windowOptions: WindowCountOptions = {
    ...(input.beforeCount === undefined ? {} : { beforeCount: input.beforeCount }),
    ...(input.afterCount === undefined ? {} : { afterCount: input.afterCount }),
  };
  const { chapterAnchors, forkAnchors, removedMarks } = collectAnchors(input);
  // Navigate prompts, not the Bot's intermediate replies. Preserve the exact location
  // of explicit forks and landmarks even when they were attached to a Bot reply.
  const landmarkItems = new Set(
    [...chapterAnchors, ...forkAnchors].map((anchor) =>
      JSON.stringify([anchor.bindingId, anchor.turnItemId]),
    ),
  );
  const allLoadedMessages = input.loadedItems
    .filter(isConversationMessageItem)
    .toSorted(
      (a, b) => a.displayOrder - b.displayOrder || a.turnItemId.localeCompare(b.turnItemId),
    );
  for (const fork of forkAnchors) {
    // Native forks can anchor to an internal checkpoint; keep the visible message immediately
    // before that checkpoint as the graphical parent, not a new dot for the checkpoint itself.
    const cut = allLoadedMessages.findLast(
      (item) => item.bindingId === fork.bindingId && item.displayOrder <= fork.displayOrder,
    );
    if (cut) landmarkItems.add(JSON.stringify([cut.bindingId, cut.turnItemId]));
  }
  const loadedMessages = allLoadedMessages.filter(
    (item) =>
      item.item.type === "user_message" ||
      landmarkItems.has(JSON.stringify([item.bindingId, item.turnItemId])),
  );

  const drafts = buildMainTrackDrafts(input, removedMarks, loadedMessages, windowOptions, labels);
  for (const item of input.loadedItems) {
    if (item.item.type !== "handoff" && item.item.type !== "compaction") continue;
    const host = findMainDraftForOrder(drafts, {
      bindingId: item.bindingId,
      turnItemId: null,
      displayOrder: item.displayOrder,
    });
    if (host && host.landmark === undefined) {
      host.landmark = { kind: "segment", label: item.textPreview.trim() || labels.segment };
    }
  }
  applyChapterAnchorsToDrafts(drafts, chapterAnchors, input, windowOptions, labels.assistant);
  drafts.sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));

  const turns: BranchRailTurn[] = [];
  const targetsByTurnId = new Map<string, HistoryRailNodeTarget>();
  const displayOrderByTurnId = new Map<string, number>();

  for (let index = 0; index < drafts.length; index += 1) {
    const draft = drafts[index]!;
    turns.push({
      id: draft.id,
      kind: "turn",
      role: draft.role,
      parentId: index > 0 ? drafts[index - 1]!.id : null,
      branchId: input.conversationId,
      markdown: draft.markdown,
      authorLabel: draft.authorLabel,
      timestamp: draft.timestamp,
      ...(draft.landmark ? { landmark: draft.landmark } : {}),
    });
    targetsByTurnId.set(draft.id, draft.target);
    displayOrderByTurnId.set(draft.id, draft.displayOrder);
  }

  for (const fork of forkAnchors) {
    const parentDraft = findMainDraftForOrder(drafts, fork);
    const id = `fork:${fork.forkConversationId}:${fork.anchorId}`;
    turns.push({
      id,
      kind: "turn",
      role: "assistant",
      parentId: parentDraft?.id ?? null,
      branchId: fork.forkConversationId,
      markdown: fork.title,
      authorLabel: labels.assistant,
      timestamp: formatRailTime(fork.anchoredAt, input),
      branchLabel: fork.title,
    });
    targetsByTurnId.set(id, {
      kind: "fork_branch",
      conversationId: input.conversationId,
      forkConversationId: fork.forkConversationId,
      anchor: fork,
      displayOrder: fork.displayOrder,
    });
    displayOrderByTurnId.set(id, fork.displayOrder);
  }

  return {
    mainBranchId: input.conversationId,
    turns,
    chapterAnchors,
    forkAnchors,
    targetsByTurnId,
    displayOrderByTurnId,
  };
}

export function resolveVisibleRailRangeForDisplayOrder(
  projection: ConversationHistoryProjection,
  visibleRange: { readonly start: number; readonly end: number } | null,
): BranchRailVisibleRange | null {
  if (!visibleRange) return null;
  const mainTurns = projection.turns.filter((turn) => turn.branchId === projection.mainBranchId);
  let start: number | null = null;
  let end: number | null = null;
  let preceding: number | null = null;
  for (let index = 0; index < mainTurns.length; index += 1) {
    const order = projection.displayOrderByTurnId.get(mainTurns[index]!.id);
    if (order !== undefined && order < visibleRange.start) preceding = index;
    if (order !== undefined && order >= visibleRange.start && order <= visibleRange.end) {
      start ??= index;
      end = index;
    }
  }
  // Long replies and tool rows can fill the viewport without their user turn.
  if (start !== null && end !== null) return { start, end };
  return preceding === null ? null : { start: preceding, end: preceding };
}

export function dispatchHistoryRailSelection(
  turn: Pick<BranchRailTurn, "id">,
  projection: ConversationHistoryProjection,
  handlers: HistoryRailSelectionHandlers,
): HistoryRailNodeTarget | null {
  const target = projection.targetsByTurnId.get(turn.id) ?? null;
  if (target === null) return null;
  if (target.kind === "fork_branch") {
    handlers.onSwitchForkLayer?.(target.forkConversationId, target.anchor);
  } else if (target.kind === "chapter_anchor") {
    handlers.onJumpToAnchor?.(target.request, target);
  } else if (
    target.kind === "ruler_bucket" &&
    target.anchorId !== null &&
    handlers.onJumpToAnchor
  ) {
    handlers.onJumpToAnchor(target.request, target);
  } else {
    handlers.onJumpToTurnItem?.(target.request, target);
  }
  return target;
}
