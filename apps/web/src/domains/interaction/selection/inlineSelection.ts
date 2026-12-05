import { FileResourceRef, ConversationResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { collectFloatingViews, collectResourcesViews, type SpaceLayout } from "~/space/spaceLayout";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type { SelectionReference } from "../target/interactionTargetTypes";

const MAX_EXCERPT_CHARS = 8000;
const decodeFileResource = Schema.decodeUnknownOption(FileResourceRef);
const decodeConversationResource = Schema.decodeUnknownOption(ConversationResourceRef);

export interface TextSpan {
  readonly excerpt: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface InlineFileOffer {
  readonly kind: "file";
  readonly path: string;
  readonly projectId?: string | undefined;
  readonly label: string;
  readonly excerpt: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface InlineMessageOffer {
  readonly kind: "message";
  readonly conversationId: string;
  readonly anchor: string;
  readonly label: string;
  readonly excerpt: string;
  readonly startLine: number;
  readonly endLine: number;
}

export type InlineSelectionOffer = InlineFileOffer | InlineMessageOffer;

export function lineRangeForOffsets(text: string, start: number, end: number) {
  const startLine = text.slice(0, start).split(/\r\n|\r|\n/).length;
  const endLine = startLine + text.slice(start, end).split(/\r\n|\r|\n/).length - 1;
  return { startLine, endLine };
}

export function spanFromOffsets(text: string, start: number, end: number): TextSpan | null {
  if (end <= start) return null;
  const excerpt = text.slice(start, Math.min(end, start + MAX_EXCERPT_CHARS));
  if (excerpt.trim() === "") return null;
  return { excerpt, ...lineRangeForOffsets(text, start, start + excerpt.length) };
}

export function locateExcerpt(source: string, excerpt: string): TextSpan | null {
  const needle = excerpt.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (needle.trim() === "") return null;
  const haystack = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const start = haystack.indexOf(needle.slice(0, MAX_EXCERPT_CHARS));
  if (start < 0) return null;
  const clipped = needle.slice(0, MAX_EXCERPT_CHARS);
  return { excerpt: clipped, ...lineRangeForOffsets(haystack, start, start + clipped.length) };
}

export function spanFromPlainText(excerpt: string, startLine: number): TextSpan | null {
  const clipped = excerpt.slice(0, MAX_EXCERPT_CHARS);
  if (clipped.trim() === "" || startLine < 1) return null;
  return {
    excerpt: clipped,
    startLine,
    endLine: startLine + clipped.split(/\r\n|\r|\n/).length - 1,
  };
}

export function fileLabel(path: string) {
  const normalized = path.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  const slash = normalized.lastIndexOf("/");
  const name = slash === -1 ? normalized : normalized.slice(slash + 1);
  return name.trim() || normalized;
}

export function fileResourceForPath(layout: SpaceLayout, path: string) {
  const views = [
    ...(layout.navigation.view ? [layout.navigation.view] : []),
    ...layout.activity.extras.views,
    ...collectResourcesViews(layout.resources),
    ...collectFloatingViews(layout),
  ];
  for (const view of views) {
    if (view.resource.kind === "file" && view.resource.path === path) return view.resource;
  }
  return null;
}

export function selectionFromOffer(
  offer: InlineSelectionOffer,
  layout: SpaceLayout | null,
): SelectionReference | null {
  if (offer.kind === "message") {
    const resource = decodeConversationResource({
      kind: "conversation",
      conversationId: offer.conversationId,
    });
    const label = offer.label.trim();
    if (Option.isNone(resource) || label.length === 0) return null;
    return {
      resource: resource.value,
      label,
      excerpt: offer.excerpt,
      range: { startLine: offer.startLine, endLine: offer.endLine },
    };
  }
  const fromLayout = layout ? fileResourceForPath(layout, offer.path) : null;
  const resource =
    fromLayout ??
    (offer.projectId
      ? Option.getOrNull(
          decodeFileResource({ kind: "file", projectId: offer.projectId, path: offer.path }),
        )
      : null);
  const label = offer.label.trim();
  if (!resource || label.length === 0) return null;
  return {
    resource,
    label,
    excerpt: offer.excerpt,
    range: { startLine: offer.startLine, endLine: offer.endLine },
  };
}

/**
 * Writes a selection chip onto the current explicit target.
 * Does not change that target, a project cwd, or send the draft.
 */
export function applyInlineSelection(
  store: Pick<InteractionTargetStore, "getActiveTarget" | "setDraftSelection">,
  selection: SelectionReference,
): boolean {
  const target = store.getActiveTarget();
  if (!target) return false;
  const conversationId = target.conversationId;
  store.setDraftSelection(conversationId, selection);
  return store.getActiveTarget()?.conversationId === conversationId;
}
