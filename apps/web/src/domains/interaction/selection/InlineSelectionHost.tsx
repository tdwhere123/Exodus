import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ConversationId } from "@exodus/contracts/protocol/identity";

import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import type { SpaceLayout } from "~/space/spaceLayout";
import { ChatCircle, PaperPlaneTilt } from "~/ui/icons";

import { requestComposerFocus } from "../composer/placement/composerFocus";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import { useActiveInteractionTarget } from "../target/useInteractionTarget";
import {
  applyInlineSelection,
  fileLabel,
  fileResourceAtSelection,
  locateExcerpt,
  openFileInPane,
  selectionFromOffer,
  selectionTarget,
  spanFromOffsets,
  spanFromPlainText,
  type InlineSelectionOffer,
} from "./inlineSelection";
import { readInlineSelectionSource } from "./InlineSelectionRoot";
import "./inline-selection.css";

interface PositionedOffer extends NonNullable<ReturnType<typeof selectionTarget>> {
  readonly offer: InlineSelectionOffer;
  readonly left: number;
  readonly top: number;
  readonly keyboardInvoker?: HTMLElement;
  readonly chosenConversationId?: ConversationId;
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
  const renderedRange = source.readRenderedSpan ? selectionRangeInside(element) : null;
  const span = source.readRenderedSpan
    ? renderedRange && source.readRenderedSpan(element, renderedRange, text)
    : offsets
      ? spanFromOffsets(text, offsets.start, offsets.end)
      : captureDomSpan(element, text);
  if (!span) return null;
  if (source.kind === "message") {
    const conversationId = source.conversationId?.trim() ?? "";
    const anchor = source.anchor?.trim() ?? "";
    const label = source.label.trim();
    if (!conversationId || !anchor || !label) return null;
    return {
      kind: "message",
      conversationId,
      anchor,
      ...(source.messageLocation ? { messageLocation: source.messageLocation } : {}),
      label,
      ...span,
    };
  }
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

export function InlineSelectionHost({
  store = defaultInteractionTargetStore,
  space = defaultSpaceStore,
}: {
  readonly space?: SpaceStore;
  readonly store?: InteractionTargetStore | undefined;
}) {
  const gt = useGT();
  const { effectiveLayout: layout, viewConversationId } = useSyncExternalStore(
    space.subscribe,
    space.getSnapshot,
    space.getSnapshot,
  );
  const explicit = useActiveInteractionTarget(store);
  const target = explicit?.conversationId ?? viewConversationId;
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [positioned, setPositioned] = useState<PositionedOffer | null>(null);
  const session = useSyncExternalStore(store.subscribe, store.getSession, store.getSession);
  const resolvable =
    positioned !== null &&
    positioned.session === session &&
    offerIsResolvable(positioned.offer, layout);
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
      const current = space.getSnapshot();
      const offer = root
        ? captureRegistered(root, current.effectiveLayout)
        : captureEditor(event, current.effectiveLayout);
      const destination = selectionTarget(current, store);
      if (!offer || !destination) {
        setPositioned(null);
        return;
      }
      const point = selectionPoint(event.clientX, event.clientY);
      setPositioned({ offer, ...point, ...destination });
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
      const current = space.getSnapshot();
      const destination = selectionTarget(current, store);
      if (!root || !(invoker instanceof HTMLElement) || !destination) return;
      const offer = captureRegistered(root, current.effectiveLayout);
      if (!offer || !offerIsResolvable(offer, current.effectiveLayout)) return;
      event.preventDefault();
      const rect = invoker.getBoundingClientRect();
      const point = selectionPoint(rect.left, rect.top);
      setPositioned({
        offer,
        ...point,
        keyboardInvoker: invoker,
        ...destination,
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
  }, [keyboardInvoker, space, store]);

  if (!resolvable || !positioned) return null;
  const offer = positioned.offer;
  const destination =
    positioned.chosenConversationId ??
    (positioned.alternativeConversationId ? null : positioned.conversationId);
  const commit = (intent: "insert" | "ask") => {
    const current = space.getSnapshot();
    const selection = selectionFromOffer(offer, current.effectiveLayout);
    if (!selection) return;
    if (!destination || !applyInlineSelection(store, selection, current, positioned, destination)) {
      setPositioned(null);
      if (keyboardInvoker?.isConnected) keyboardInvoker.focus({ preventScroll: true });
      return;
    }
    setPositioned(null);
    window.getSelection()?.removeAllRanges();
    if (intent === "ask") requestComposerFocus(destination, space, store);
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
      {positioned.alternativeConversationId ? (
        <div role="group" aria-label={gt("Choose quote destination")}>
          {[positioned.conversationId, positioned.alternativeConversationId].map((id, index) => (
            <button
              key={id}
              type="button"
              aria-pressed={destination === id}
              onClick={() => setPositioned({ ...positioned, chosenConversationId: id })}
            >
              {index === 0
                ? gt("Input conversation: {conversation}", { conversation: id })
                : gt("Viewed conversation: {conversation}", { conversation: id })}
            </button>
          ))}
        </div>
      ) : (
        <span>{gt("Quote to: {conversation}", { conversation: positioned.conversationId })}</span>
      )}
      <button type="button" disabled={!target || !destination} onClick={() => commit("insert")}>
        <ChatCircle size={14} aria-hidden="true" />
        {gt("Bring into conversation")}
      </button>
      <button type="button" disabled={!target || !destination} onClick={() => commit("ask")}>
        <PaperPlaneTilt size={14} aria-hidden="true" />
        {gt("Quick ask")}
      </button>
    </div>
  );
}
