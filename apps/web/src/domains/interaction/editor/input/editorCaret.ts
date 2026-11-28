import type { Editor } from "@tiptap/core";
import {
  flatToPm,
  markdownToFlat,
  serializedMarkdownOffset,
  serializeEditorDoc,
} from "../doc/composerDocSerialization";

export function isCaretOnVisualEdge(
  editor: Editor | null,
  snapshot: { value: string; expandedCursor: number },
  edge: "start" | "end",
) {
  if (snapshot.value.length === 0) return true;
  const beforeCaret = snapshot.value.slice(0, snapshot.expandedCursor);
  const afterCaret = snapshot.value.slice(snapshot.expandedCursor);
  if (edge === "start" ? beforeCaret.includes("\n") : afterCaret.includes("\n")) {
    return false;
  }
  const rootElement = editor?.view.dom;
  const selection = window.getSelection();
  if (
    !rootElement ||
    !selection ||
    !selection.isCollapsed ||
    selection.rangeCount === 0 ||
    !selection.anchorNode ||
    !rootElement.contains(selection.anchorNode)
  ) {
    return false;
  }
  const caretRect = caretLineRect(selection.getRangeAt(0), edge);
  if (!caretRect) return false;
  const edgeElement =
    edge === "start" ? rootElement.firstElementChild : rootElement.lastElementChild;
  const edgeRect = (edgeElement ?? rootElement).getBoundingClientRect();
  const threshold = caretRect.height / 2;
  return edge === "start"
    ? caretRect.top - edgeRect.top < threshold
    : edgeRect.bottom - caretRect.bottom < threshold;
}

/** Placing the caret can show Markdown markers, so place it again in the shown source. */
export function selectMarkdownOffset(editor: Editor, source: string, offset: number): void {
  for (let pass = 0; pass < 2; pass += 1) {
    const map = serializeEditorDoc(editor.state.doc);
    const pos = flatToPm(
      map,
      markdownToFlat(map, serializedMarkdownOffset(source, map.value, offset)),
    );
    const { selection } = editor.state;
    if (pass > 0 && selection.empty && selection.from === pos) return;
    editor.commands.setTextSelection(pos);
  }
}

/** Native scrolling follows only real input; explicitly reveal programmatically placed carets. */
export function scrollEditorCaretIntoView(editor: Editor): void {
  editor.view.dispatch(editor.state.tr.scrollIntoView());
}

/** Scrolls only the editor's own box: a mounting composer must not move the timeline or page. */
export function revealCaretInEditor(editor: Editor): void {
  const scroller = editor.view.dom;
  const caret = editor.view.coordsAtPos(editor.state.selection.head);
  const box = scroller.getBoundingClientRect();
  // Padding can be reserved for controls drawn over the box, such as mobile pending-answer actions.
  const style = getComputedStyle(scroller);
  const bottom = box.bottom - parseFloat(style.paddingBottom);
  const top = box.top + parseFloat(style.paddingTop);
  if (caret.bottom > bottom) scroller.scrollTop += caret.bottom - bottom;
  else if (caret.top < top) scroller.scrollTop -= top - caret.top;
}

function caretLineRect(range: Range, edge: "start" | "end"): DOMRect | null {
  const collapsedRects = Array.from(range.getClientRects()).filter((rect) => rect.height > 0);
  const collapsedRect = edge === "start" ? collapsedRects.at(-1) : collapsedRects[0];
  if (collapsedRect) return collapsedRect;

  const container = range.startContainer;
  if (container.nodeType === 3) {
    const textNode = container as Text;
    if (textNode.data.length === 0) return null;
    const probeStart = Math.max(
      0,
      Math.min(
        edge === "start" ? range.startOffset : range.startOffset - 1,
        textNode.data.length - 1,
      ),
    );
    const probeRange = document.createRange();
    probeRange.setStart(textNode, probeStart);
    probeRange.setEnd(textNode, probeStart + 1);
    const probeRect = Array.from(probeRange.getClientRects()).find((rect) => rect.height > 0);
    if (probeRect) return probeRect;
    const boundingRect = probeRange.getBoundingClientRect();
    return boundingRect.height > 0 ? boundingRect : null;
  }

  if (!(container instanceof HTMLElement)) return null;
  const neighbour =
    container.childNodes[Math.max(0, range.startOffset - 1)] ??
    container.childNodes[range.startOffset];
  if (neighbour instanceof HTMLElement) {
    const neighbourRect = neighbour.getBoundingClientRect();
    if (neighbourRect.height > 0) return neighbourRect;
  } else if (neighbour instanceof Text && neighbour.data.length > 0) {
    const isBeforeCaret = neighbour === container.childNodes[range.startOffset - 1];
    const probeStart = isBeforeCaret ? neighbour.data.length - 1 : 0;
    const probeRange = document.createRange();
    probeRange.setStart(neighbour, probeStart);
    probeRange.setEnd(neighbour, probeStart + 1);
    const probeRect = Array.from(probeRange.getClientRects()).find((rect) => rect.height > 0);
    if (probeRect) return probeRect;
  }
  const containerRect = container.getBoundingClientRect();
  return containerRect.height > 0 ? containerRect : null;
}
