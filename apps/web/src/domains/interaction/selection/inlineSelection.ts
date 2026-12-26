import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { FileResourceRef, ConversationResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  collectFloatingViews,
  collectResourcesViews,
  getActivePaneView,
  resourcePanes,
  type SpaceLayout,
  type ViewGroup,
  type ViewRef,
} from "~/space/spaceLayout";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import type { SpaceStoreSnapshot } from "~/space/spaceStore";
import type { SelectionReference } from "../target/interactionTargetTypes";

const MAX_EXCERPT_CHARS = 8000;
const decodeFileResource = Schema.decodeUnknownOption(FileResourceRef);
const decodeConversationResource = Schema.decodeUnknownOption(ConversationResourceRef);

export interface TextSpan {
  readonly excerpt: string;
  readonly startLine: number;
  readonly endLine: number;
}

export type ExcerptSpan = Pick<TextSpan, "excerpt"> &
  Partial<Pick<TextSpan, "startLine" | "endLine">>;

export interface InlineFileOffer extends ExcerptSpan {
  readonly kind: "file";
  readonly path: string;
  /** Project that owned the editor or preview where the text was selected. */
  readonly projectId?: string | undefined;
  /** Pane that contained the selection. Never used to search other panes by path. */
  readonly paneId?: string | undefined;
  readonly label: string;
}

export interface InlineMessageOffer extends ExcerptSpan {
  readonly kind: "message";
  readonly conversationId: string;
  readonly anchor: string;
  readonly messageLocation?: SelectionReference["messageLocation"];
  readonly label: string;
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

export function boundedExcerpt(excerpt: string): string | null {
  const clipped = excerpt.slice(0, MAX_EXCERPT_CHARS);
  return clipped.trim() === "" ? null : clipped;
}

export function spanFromPlainText(excerpt: string, startLine: number): TextSpan | null {
  const clipped = boundedExcerpt(excerpt);
  if (clipped === null || startLine < 1) return null;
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

function fileViews(layout: SpaceLayout): readonly ViewRef[] {
  return [
    ...(layout.navigation.view ? [layout.navigation.view] : []),
    ...layout.activity.extras.views,
    ...collectResourcesViews(layout.resources),
    ...collectFloatingViews(layout),
  ];
}

function paneGroup(layout: SpaceLayout, paneId: string): ViewGroup | null {
  const pane = resourcePanes(layout.resources).find((item) => item.id === paneId);
  if (pane) return pane;
  return layout.floating.find((item) => item.paneId === paneId)?.viewGroup ?? null;
}

function uniqueFileResource(views: readonly ViewRef[]) {
  const files = views.flatMap((view) => (view.resource.kind === "file" ? [view.resource] : []));
  const projectIds = new Set(files.map((resource) => resource.projectId));
  if (projectIds.size !== 1) return null;
  return files[0] ?? null;
}

function resourceInGroup(group: ViewGroup, path: string) {
  const active = getActivePaneView(group);
  if (active?.resource.kind === "file" && active.resource.path === path) return active.resource;
  return uniqueFileResource(
    group.views.filter((view) => view.resource.kind === "file" && view.resource.path === path),
  );
}

/**
 * The file open where the selection happened.
 * A path alone is a reference only when every open copy belongs to one project.
 */
export function fileResourceAtSelection(layout: SpaceLayout, path: string, paneId: string | null) {
  if (paneId) {
    const group = paneGroup(layout, paneId);
    return group ? resourceInGroup(group, path) : null;
  }
  return uniqueFileResource(
    fileViews(layout).filter(
      (view) => view.resource.kind === "file" && view.resource.path === path,
    ),
  );
}

export function fileResourceForPath(layout: SpaceLayout, path: string) {
  return fileResourceAtSelection(layout, path, null);
}

export function openFileInPane(layout: SpaceLayout, paneId: string) {
  const group = paneGroup(layout, paneId);
  if (!group) return null;
  const active = getActivePaneView(group);
  return active?.resource.kind === "file" ? active.resource : null;
}

function fileResourceFromOffer(offer: InlineFileOffer, layout: SpaceLayout | null) {
  if (offer.projectId) {
    return Option.getOrNull(
      decodeFileResource({ kind: "file", projectId: offer.projectId, path: offer.path }),
    );
  }
  if (!layout) return null;
  return fileResourceAtSelection(layout, offer.path, offer.paneId ?? null);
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
    const messageAnchor = offer.anchor.trim();
    if (Option.isNone(resource) || label.length === 0 || messageAnchor.length === 0) return null;
    return {
      resource: resource.value,
      label,
      excerpt: offer.excerpt,
      messageAnchor: TrimmedNonEmptyString.make(messageAnchor),
      ...(offer.messageLocation ? { messageLocation: offer.messageLocation } : {}),
      ...(offer.startLine === undefined || offer.endLine === undefined
        ? {}
        : { range: { startLine: offer.startLine, endLine: offer.endLine } }),
    };
  }
  const resource = fileResourceFromOffer(offer, layout);
  const label = offer.label.trim();
  if (!resource || label.length === 0) return null;
  return {
    resource,
    label,
    excerpt: offer.excerpt,
    ...(offer.startLine === undefined || offer.endLine === undefined
      ? {}
      : { range: { startLine: offer.startLine, endLine: offer.endLine } }),
  };
}

type SelectionSpace = Pick<SpaceStoreSnapshot, "activeSpaceId" | "viewConversationId">;

export function selectionTarget(
  space: SelectionSpace,
  store: Pick<InteractionTargetStore, "getActiveTarget" | "getSession">,
) {
  const session = store.getSession();
  if (typeof session === "string") return null;
  const explicit = store.getActiveTarget()?.conversationId;
  const conversationId = explicit ?? space.viewConversationId ?? undefined;
  const alternativeConversationId =
    explicit && space.viewConversationId && explicit !== space.viewConversationId
      ? space.viewConversationId
      : undefined;
  return conversationId === undefined
    ? null
    : {
        spaceId: space.activeSpaceId,
        conversationId,
        session,
        ...(alternativeConversationId ? { alternativeConversationId } : {}),
      };
}

/** A quote belongs to the Space and conversation in which the user made it. */
export function applyInlineSelection(
  store: Pick<InteractionTargetStore, "getActiveTarget" | "setDraftSelection" | "getSession">,
  selection: SelectionReference,
  space: SelectionSpace,
  captured: NonNullable<ReturnType<typeof selectionTarget>>,
  destination = captured.conversationId,
): boolean {
  const current = selectionTarget(space, store);
  if (
    !current ||
    captured.session !== current.session ||
    captured.spaceId !== current.spaceId ||
    captured.conversationId !== current.conversationId ||
    captured.alternativeConversationId !== current.alternativeConversationId ||
    (destination !== captured.conversationId && destination !== captured.alternativeConversationId)
  )
    return false;
  store.setDraftSelection(destination, selection);
  return true;
}
