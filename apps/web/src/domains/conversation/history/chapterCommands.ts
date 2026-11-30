import {
  isChapterAnchorDeletable,
  isChapterAnchorRenamable,
  makeChapterCreateMarkEnvelope,
  makeChapterDeleteMarkEnvelope,
  makeChapterRenameMarkEnvelope,
} from "@exodus/client-runtime/conversation/timeline";
import type { ChapterAnchor } from "@exodus/contracts/conversation";
import type { BindingId, ConversationId, TurnItemId } from "@exodus/contracts/protocol/identity";

export type ChapterMarkCommandEnvelope =
  | ReturnType<typeof makeChapterCreateMarkEnvelope>
  | ReturnType<typeof makeChapterRenameMarkEnvelope>
  | ReturnType<typeof makeChapterDeleteMarkEnvelope>;

export interface ChapterAnchorActionPermissions {
  readonly canRename: boolean;
  readonly canDelete: boolean;
}

const DEFAULT_CHAPTER_EXCERPT_MAX_CHARS = 48;

export function formatIsoPart(
  iso: string,
  options: Intl.DateTimeFormatOptions,
  fallbackRange: readonly [number, number],
  locale?: string,
  timeZone?: string,
): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      ...options,
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(ms));
  } catch {
    return iso.slice(fallbackRange[0], fallbackRange[1]);
  }
}

function extractFirstSentence(text: string, maxChars: number): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[#>*\-\s]+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) return "";
  const match = cleaned.match(/^.+?[.!?。！？](?=\s|$)/u);
  const sentence = (match ? match[0] : cleaned).trim();
  if (sentence.length <= maxChars) return sentence;
  const slice = sentence.slice(0, maxChars - 1).trimEnd();
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.5) ? slice.slice(0, lastSpace) : slice;
  return `${cut}…`;
}

/** Deterministic local short date + truncated first sentence; never calls a model. */
export function buildDefaultChapterTitle(
  anchoredAtIso: string,
  excerptText: string,
  options?: {
    readonly locale?: string;
    readonly timeZone?: string;
    readonly maxChars?: number;
    readonly fallbackTitle?: string;
  },
): string {
  const datePart = formatIsoPart(
    anchoredAtIso,
    { month: "short", day: "numeric" },
    [0, 10],
    options?.locale,
    options?.timeZone,
  );
  const sentencePart = extractFirstSentence(
    excerptText,
    options?.maxChars ?? DEFAULT_CHAPTER_EXCERPT_MAX_CHARS,
  );
  if (datePart.length > 0 && sentencePart.length > 0) return `${datePart} · ${sentencePart}`;
  return sentencePart || datePart || options?.fallbackTitle?.trim() || "";
}

export function resolveChapterAnchorActions(anchor: ChapterAnchor): ChapterAnchorActionPermissions {
  return {
    canRename: isChapterAnchorRenamable(anchor),
    canDelete: isChapterAnchorDeletable(anchor),
  };
}

export function createChapterMarkCommand(input: {
  readonly requestId: string;
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId | null;
  readonly title?: string | null;
  readonly anchoredAtIso?: string;
  readonly excerptText?: string;
  readonly locale?: string;
  readonly timeZone?: string;
  readonly fallbackTitle?: string;
}): ReturnType<typeof makeChapterCreateMarkEnvelope> | null {
  const title =
    input.title?.trim() ||
    buildDefaultChapterTitle(input.anchoredAtIso ?? "", input.excerptText ?? "", {
      ...(input.locale ? { locale: input.locale } : {}),
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      ...(input.fallbackTitle ? { fallbackTitle: input.fallbackTitle } : {}),
    }).trim();
  if (title.length === 0) return null;
  return makeChapterCreateMarkEnvelope({
    requestId: input.requestId,
    conversationId: input.conversationId,
    bindingId: input.bindingId,
    turnItemId: input.turnItemId,
    title,
  });
}

export function renameChapterMarkCommand(input: {
  readonly requestId: string;
  readonly anchor: ChapterAnchor;
  readonly title: string;
}): ReturnType<typeof makeChapterRenameMarkEnvelope> | null {
  const title = input.title.trim();
  if (!isChapterAnchorRenamable(input.anchor) || title.length === 0) return null;
  return makeChapterRenameMarkEnvelope({
    requestId: input.requestId,
    anchorId: input.anchor.anchorId,
    title,
    expectedVersion: input.anchor.version,
  });
}

export function deleteChapterMarkCommand(input: {
  readonly requestId: string;
  readonly anchor: ChapterAnchor;
}): ReturnType<typeof makeChapterDeleteMarkEnvelope> | null {
  if (!isChapterAnchorDeletable(input.anchor)) return null;
  return makeChapterDeleteMarkEnvelope({
    requestId: input.requestId,
    anchorId: input.anchor.anchorId,
    expectedVersion: input.anchor.version,
  });
}
