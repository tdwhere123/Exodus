import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";

import { defaultSpaceStore } from "~/space/spaceStore";
import type { SpaceLayout } from "~/space/spaceLayout";
import { ChatCircle, PaperPlaneTilt } from "~/ui/icons";

import { requestComposerFocus } from "../composer/composerProjection";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import { useActiveInteractionTarget } from "../target/useInteractionTarget";
import {
  fileLabel,
  fileResourceAtSelection,
  locateExcerpt,
  openFileInPane,
  selectionFromOffer,
  spanFromOffsets,
  spanFromPlainText,
  type InlineSelectionOffer,
} from "./inlineSelection";
import { readInlineSelectionSource } from "./InlineSelectionRoot";
import "./inline-selection.css";

interface PositionedOffer {
  readonly offer: InlineSelectionOffer;
  readonly left: number;
  readonly top: number;
  readonly keyboardInvoker?: HTMLElement;
  readonly conversationId: ConversationId;
}

function breadcrumbPath(section: HTMLElement) {
  const file = section.querySelector("[data-slot='document-breadcrumb-file']")?.textContent?.trim();
  if (!file) return null;
  const directory = section
    .querySelector("[data-slot='document-breadcrumb-dir']")
    ?.textContent?.trim();
  return directory ? `${directory}/${file}` : file;
}

function paneIdFrom(element: HTMLElement) {
  const paneId = element.closest("[data-pane-id]")?.getAttribute("data-pane-id");
  if (paneId) return paneId;
  const outlet = element.closest("[data-ex-outlet]")?.getAttribute("data-ex-outlet") ?? "";
  return outlet.startsWith("floating-") ? outlet.slice("floating-".length) : null;
}

function fileWhereSelected(element: HTMLElement, layout: SpaceLayout, path: string | null) {
  const paneId = paneIdFrom(element);
  if (path) return fileResourceAtSelection(layout, path, paneId);
  return paneId ? openFileInPane(layout, paneId) : null;
}

function domSpan(root: HTMLElement, range: Range, excerpt: string) {
  const before = range.cloneRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  return spanFromPlainText(excerpt, before.toString().split("\n").length);
}

function selectionRangeInside(element: HTMLElement) {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (element.contains(range.commonAncestorContainer)) return range;
  const root = range.commonAncestorContainer.getRootNode();
  if (root instanceof ShadowRoot && element.contains(root.host)) return range;
  return null;
}

function captureDomSpan(element: HTMLElement, sourceText: string) {
  const range = selectionRangeInside(element);
  if (!range) return null;
  const excerpt = range.toString();
  return locateExcerpt(sourceText, excerpt) ?? domSpan(element, range, excerpt);
}

function captureRegistered(element: HTMLElement, layout: SpaceLayout): InlineSelectionOffer | null {
  const source = readInlineSelectionSource(element);
  if (!source || source.kind === "attachment") return null;
  const text = source.getText();
  const offsets = source.readOffsets?.() ?? null;
  const plainSpan = () =>
    offsets ? spanFromOffsets(text, offsets.start, offsets.end) : captureDomSpan(element, text);
  if (source.kind === "message") {
    const span = plainSpan();
    if (!span) return null;
    const conversationId = source.conversationId?.trim() ?? "";
    const anchor = source.anchor?.trim() ?? "";
    const label = source.label.trim();
    if (!conversationId || !anchor || !label) return null;
    return {
      kind: "message",
      conversationId,
      anchor,
      label,
      ...span,
    };
  }
  const renderedRange = source.readRenderedSpan ? selectionRangeInside(element) : null;
  const span = source.readRenderedSpan
    ? renderedRange && source.readRenderedSpan(element, renderedRange, text)
    : plainSpan();
  if (!span) return null;
  const path = source.path?.trim() ?? "";
  if (!path) return null;
  const located = source.projectId
    ? { projectId: source.projectId, path }
    : fileWhereSelected(element, layout, path);
  if (!located) return null;
  return {
    kind: "file",
    path: located.path,
    projectId: located.projectId,
    label: source.label.trim() || fileLabel(located.path),
    ...span,
  };
}

function captureEditor(
  event: PointerEvent,
  layout: SpaceLayout,
): Extract<InlineSelectionOffer, { kind: "file" }> | null {
  const pathNodes = event.composedPath();
  const textarea = pathNodes.find(
    (node): node is HTMLTextAreaElement =>
      node instanceof HTMLTextAreaElement &&
      Boolean(node.closest("[data-slot='project-file-editor-source']")),
  );
  if (textarea) {
    const section = textarea.closest("[data-slot='project-file-editor']");
    if (!(section instanceof HTMLElement)) return null;
    const located = fileWhereSelected(section, layout, breadcrumbPath(section));
    const span = spanFromOffsets(textarea.value, textarea.selectionStart, textarea.selectionEnd);
    if (!located || !span) return null;
    return {
      kind: "file",
      path: located.path,
      projectId: located.projectId,
      label: fileLabel(located.path),
      ...span,
    };
  }
  const preview = pathNodes.find(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && node.matches("[data-slot='project-file-editor-preview']"),
  );
  if (!preview) return null;
  const section = preview.closest("[data-slot='project-file-editor']");
  if (!(section instanceof HTMLElement)) return null;
  const located = fileWhereSelected(section, layout, breadcrumbPath(section));
  const range = selectionRangeInside(preview);
  if (!located || !range) return null;
  const excerpt = range.toString();
  const source = section.querySelector("textarea")?.value;
  const span = (source ? locateExcerpt(source, excerpt) : null) ?? domSpan(preview, range, excerpt);
  if (!span) return null;
  return {
    kind: "file",
    path: located.path,
    projectId: located.projectId,
    label: fileLabel(located.path),
    ...span,
  };
}

function registeredSelectionRoot(path: readonly EventTarget[]) {
  return path.find(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && node.hasAttribute("data-inline-selection"),
  );
}

function ignoredSelectionTarget(path: readonly EventTarget[]) {
  return path.some(
    (node) =>
      node instanceof Element &&
      Boolean(
        node.closest(
          "[data-slot='inline-selection-popover'], [data-slot='exodus-composer'], [data-slot='floating-composer'], [data-slot='composer-dock-restore']",
        ),
      ),
  );
}

// CodeMirror search changes the editor selection while its toolbar still has focus.
function isEditorPanelTarget(path: readonly EventTarget[]) {
  return path.some(
    (node) => node instanceof Element && node.closest(".cm-editor .cm-panels") !== null,
  );
}

function selectionPoint(fallbackX: number, fallbackY: number) {
  const selection = document.getSelection();
  const rect =
    selection && selection.rangeCount > 0 ? selection.getRangeAt(0).getBoundingClientRect() : null;
  if (rect && (rect.width > 0 || rect.height > 0 || rect.top > 0)) {
    return { left: rect.left, top: rect.top };
  }
  return { left: fallbackX, top: fallbackY };
}

function offerIsResolvable(offer: InlineSelectionOffer, layout: SpaceLayout) {
  return selectionFromOffer(offer, layout) !== null;
}

function selectionConversationId(layout: SpaceLayout, explicit: ConversationId | undefined) {
  const extras = layout.activity.extras;
  const activity = extras.views.find(
    ({ identityKey }) => identityKey === extras.activeKey,
  )?.resource;
  // The temporary activity can own the visible composer without moving the anchor draft.
  return activity?.kind === "conversation" ? activity.conversationId : explicit;
}

export function InlineSelectionHost({
  store = defaultInteractionTargetStore,
  layout,
  readLayout,
}: {
  readonly readLayout?: (() => SpaceLayout) | undefined;
  readonly store?: InteractionTargetStore | undefined;
  readonly layout: SpaceLayout;
}) {
  const gt = useGT();
  const target = selectionConversationId(layout, useActiveInteractionTarget(store)?.conversationId);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [positioned, setPositioned] = useState<PositionedOffer | null>(null);
  const resolvable = positioned !== null && offerIsResolvable(positioned.offer, layout);
  const keyboardInvoker = positioned?.keyboardInvoker;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- point keyboard users at the first real action
  useLayoutEffect(() => {
    if (keyboardInvoker && resolvable) toolbarRef.current?.querySelector("button")?.focus();
  }, [keyboardInvoker, resolvable]);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- follows editor selection events outside React
  useLayoutEffect(() => {
    const dismissUnlessPopover = (event: Event) => {
      if (ignoredSelectionTarget(event.composedPath())) return;
      setPositioned(null);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const path = event.composedPath();
      if (ignoredSelectionTarget(path)) return;
      if (isEditorPanelTarget(path)) {
        setPositioned(null);
        return;
      }
      const root = registeredSelectionRoot(path);
      const offer = root ? captureRegistered(root, layout) : captureEditor(event, layout);
      const conversationId = selectionConversationId(
        readLayout?.() ?? layout,
        store.getActiveTarget()?.conversationId,
      );
      if (!offer || conversationId === undefined) {
        setPositioned(null);
        return;
      }
      const point = selectionPoint(event.clientX, event.clientY);
      setPositioned({ offer, left: point.left, top: point.top, conversationId });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && toolbarRef.current) {
        // A still-highlighted range starts a native drag when selected again.
        window.getSelection()?.removeAllRanges();
        setPositioned(null);
        if (keyboardInvoker?.isConnected) {
          event.preventDefault();
          keyboardInvoker.focus({ preventScroll: true });
        }
        return;
      }
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
      )
        return;
      const path = event.composedPath();
      if (ignoredSelectionTarget(path) || isEditorPanelTarget(path)) return;
      const root = registeredSelectionRoot(path);
      const invoker = event.target;
      const conversationId = selectionConversationId(
        readLayout?.() ?? layout,
        store.getActiveTarget()?.conversationId,
      );
      if (!root || !(invoker instanceof HTMLElement) || conversationId === undefined) return;
      const offer = captureRegistered(root, layout);
      if (!offer || !offerIsResolvable(offer, layout)) return;
      event.preventDefault();
      const rect = invoker.getBoundingClientRect();
      const point = selectionPoint(rect.left, rect.top);
      setPositioned({
        offer,
        ...point,
        keyboardInvoker: invoker,
        conversationId,
      });
    };
    window.addEventListener("pointerdown", dismissUnlessPopover);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", dismissUnlessPopover);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [keyboardInvoker, layout, readLayout, store]);

  if (!resolvable || !positioned) return null;
  const offer = positioned.offer;
  const commit = (intent: "insert" | "ask") => {
    const currentLayout = readLayout?.() ?? layout;
    const selection = selectionFromOffer(offer, currentLayout);
    if (!selection) return;
    if (
      selectionConversationId(currentLayout, store.getActiveTarget()?.conversationId) !==
      positioned.conversationId
    ) {
      setPositioned(null);
      if (keyboardInvoker?.isConnected) keyboardInvoker.focus({ preventScroll: true });
      return;
    }
    store.setDraftSelection(positioned.conversationId, selection);
    setPositioned(null);
    window.getSelection()?.removeAllRanges();
    if (intent === "ask") requestComposerFocus(defaultSpaceStore, positioned.conversationId);
    else if (keyboardInvoker?.isConnected) keyboardInvoker.focus({ preventScroll: true });
  };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      data-slot="inline-selection-popover"
      aria-label={gt("Selection actions")}
      onBlur={(event) => {
        if (keyboardInvoker && !event.currentTarget.contains(event.relatedTarget)) {
          setPositioned(null);
        }
      }}
      style={{ left: Math.max(8, positioned.left), top: Math.max(8, positioned.top - 36) }}
    >
      <button type="button" disabled={target === undefined} onClick={() => commit("insert")}>
        <ChatCircle size={14} aria-hidden="true" />
        {gt("Bring into conversation")}
      </button>
      <button type="button" disabled={target === undefined} onClick={() => commit("ask")}>
        <PaperPlaneTilt size={14} aria-hidden="true" />
        {gt("Quick ask")}
      </button>
    </div>
  );
}
