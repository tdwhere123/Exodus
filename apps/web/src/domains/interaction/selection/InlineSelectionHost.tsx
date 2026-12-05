import { useGT } from "gt-react";
import { useLayoutEffect, useState } from "react";

import { defaultSpaceStore } from "~/space/spaceStore";
import { getActiveResourceView, resourcePanes, type SpaceLayout } from "~/space/spaceLayout";
import { ChatCircle, PaperPlaneTilt } from "~/ui/icons";

import { requestComposerFocus } from "../composer/composerProjection";
import { defaultInteractionTargetStore } from "../target/interactionTargetStore";
import type { InteractionTargetStore } from "../target/interactionTargetStore";
import { useActiveInteractionTarget } from "../target/useInteractionTarget";
import {
  applyInlineSelection,
  fileLabel,
  fileResourceForPath,
  locateExcerpt,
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
}

function breadcrumbPath(section: HTMLElement) {
  const file = section.querySelector("[data-slot='document-breadcrumb-file']")?.textContent?.trim();
  if (!file) return null;
  const directory = section
    .querySelector("[data-slot='document-breadcrumb-dir']")
    ?.textContent?.trim();
  return directory ? `${directory}/${file}` : file;
}

function pathForEditor(section: HTMLElement, layout: SpaceLayout) {
  const breadcrumb = breadcrumbPath(section);
  if (breadcrumb) return breadcrumb;
  const paneId = section.closest("[data-pane-id]")?.getAttribute("data-pane-id");
  if (paneId) {
    const pane = resourcePanes(layout.resources).find((item) => item.id === paneId);
    const active = pane?.views.find((view) => view.identityKey === pane.activeKey);
    if (active?.resource.kind === "file") return active.resource.path;
  }
  const outlet = section.closest("[data-ex-outlet]")?.getAttribute("data-ex-outlet") ?? "";
  if (outlet.startsWith("floating-")) {
    const pane = layout.floating.find((item) => item.paneId === outlet.slice("floating-".length));
    const active = pane?.viewGroup.views.find(
      (view) => view.identityKey === pane.viewGroup.activeKey,
    );
    if (active?.resource.kind === "file") return active.resource.path;
  }
  const active = getActiveResourceView(layout.resources);
  return active?.resource.kind === "file" ? active.resource.path : null;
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

function captureRegistered(element: HTMLElement): InlineSelectionOffer | null {
  const source = readInlineSelectionSource(element);
  if (!source) return null;
  const text = source.getText();
  const offsets = source.readOffsets?.() ?? null;
  const span = offsets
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
      label,
      ...span,
    };
  }
  const path = source.path?.trim() ?? "";
  if (!path) return null;
  return {
    kind: "file",
    path,
    ...(source.projectId ? { projectId: source.projectId } : {}),
    label: source.label.trim() || fileLabel(path),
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
    const path = pathForEditor(section, layout);
    const span = spanFromOffsets(textarea.value, textarea.selectionStart, textarea.selectionEnd);
    if (!path || !span) return null;
    return { kind: "file", path, label: fileLabel(path), ...span };
  }
  const preview = pathNodes.find(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && node.matches("[data-slot='project-file-editor-preview']"),
  );
  if (!preview) return null;
  const section = preview.closest("[data-slot='project-file-editor']");
  if (!(section instanceof HTMLElement)) return null;
  const path = pathForEditor(section, layout);
  const range = selectionRangeInside(preview);
  if (!path || !range) return null;
  const excerpt = range.toString();
  const source = section.querySelector("textarea")?.value;
  const span = (source ? locateExcerpt(source, excerpt) : null) ?? domSpan(preview, range, excerpt);
  if (!span) return null;
  return { kind: "file", path, label: fileLabel(path), ...span };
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
  if (offer.kind === "file" && !offer.projectId && !fileResourceForPath(layout, offer.path)) {
    return false;
  }
  return selectionFromOffer(offer, layout) !== null;
}

export function InlineSelectionHost({
  store = defaultInteractionTargetStore,
  layout,
}: {
  readonly store?: InteractionTargetStore | undefined;
  readonly layout: SpaceLayout;
}) {
  const gt = useGT();
  const target = useActiveInteractionTarget(store);
  const [positioned, setPositioned] = useState<PositionedOffer | null>(null);
  const resolvable = positioned !== null && offerIsResolvable(positioned.offer, layout);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the selection offer follows pointer selection outside React
  useLayoutEffect(() => {
    const dismissUnlessPopover = (event: Event) => {
      if (ignoredSelectionTarget(event.composedPath())) return;
      setPositioned(null);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const path = event.composedPath();
      if (ignoredSelectionTarget(path)) return;
      const root = path.find(
        (node): node is HTMLElement =>
          node instanceof HTMLElement && node.hasAttribute("data-inline-selection"),
      );
      const offer = root ? captureRegistered(root) : captureEditor(event, layout);
      if (!offer) {
        setPositioned(null);
        return;
      }
      const point = selectionPoint(event.clientX, event.clientY);
      setPositioned({ offer, left: point.left, top: point.top });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPositioned(null);
    };
    window.addEventListener("pointerdown", dismissUnlessPopover);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", dismissUnlessPopover);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [layout]);

  if (!resolvable || !positioned) return null;
  const offer = positioned.offer;
  const commit = (intent: "insert" | "ask") => {
    const currentLayout = defaultSpaceStore.getSnapshot().effectiveLayout;
    const selection = selectionFromOffer(offer, currentLayout);
    if (!selection) return;
    const applied = applyInlineSelection(store, selection);
    setPositioned(null);
    window.getSelection()?.removeAllRanges();
    if (applied && intent === "ask") requestComposerFocus();
  };

  return (
    <div
      role="toolbar"
      data-slot="inline-selection-popover"
      aria-label={gt("Selection actions")}
      style={{ left: Math.max(8, positioned.left), top: Math.max(8, positioned.top - 36) }}
    >
      <button type="button" disabled={target === null} onClick={() => commit("insert")}>
        <ChatCircle size={14} aria-hidden="true" />
        {gt("Bring into conversation")}
      </button>
      <button type="button" disabled={target === null} onClick={() => commit("ask")}>
        <PaperPlaneTilt size={14} aria-hidden="true" />
        {gt("Quick ask")}
      </button>
    </div>
  );
}
