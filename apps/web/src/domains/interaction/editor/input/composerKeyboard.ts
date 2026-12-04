import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { newlineInCode, splitBlockKeepMarks } from "@tiptap/pm/commands";
import type { ResolvedPos } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorProps } from "@tiptap/pm/view";
import { isMacPlatform } from "@exodus/shared/keybindings";
import { isRichTextFormattingShortcut } from "~/shortcuts/keybindings";
import { caretLineDirection } from "../doc/composer-text-direction";
import { collapseShownMarkdownSource } from "../doc/composer-markdown-source";
import { splitOrLiftListItem } from "../doc/blocks/composerBlockExtensions";
import { stepCaretAcrossStyledEdge } from "../doc/composerInlineFormatting";
import {
  convertCodeFenceOnEnter,
  exitCodeBlockOnClosingFence,
  exitCodeBlockOnTrailingBlankLines,
  indentCodeBlock,
  indentedNewlineInCodeBlock,
  selectionInOneCodeBlock,
} from "../code/composer-code-block";

export function hasAncestor($pos: ResolvedPos, name: string): boolean {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === name) return true;
  }
  return false;
}

export function composerKeyboard(
  richText: boolean,
  readCallbacks: () => {
    onCommandKeyDown?:
      | ((key: string, event: KeyboardEvent, isListItem?: boolean) => boolean)
      | undefined;
    isNavigationShortcut?: ((event: KeyboardEvent) => boolean) | undefined;
    isFormattingShortcutReserved?: ((event: KeyboardEvent) => boolean) | undefined;
  },
): Pick<EditorProps, "handleDOMEvents" | "handleKeyDown"> {
  return {
    handleDOMEvents: {
      // Composer commands keep precedence; otherwise true skips the editor's keymaps without
      // preventDefault, so a bound app command still runs.
      keydown: (view, event) => {
        // ProseMirror can short-circuit before handleKeyDown while composing.
        if (
          event.key === "Enter" &&
          (view.composing || event.isComposing || event.keyCode === 229)
        ) {
          event.stopPropagation();
          return true;
        }
        if (!isRichTextFormattingShortcut(event)) return false;
        if (readCallbacks().onCommandKeyDown?.(event.key, event)) {
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
        return readCallbacks().isFormattingShortcutReserved?.(event) ?? false;
      },
    },
    handleKeyDown: (view, event) => {
      // In a right-to-left line the start is on the right.
      const backArrow = caretLineDirection(view.state) === "rtl" ? "ArrowRight" : "ArrowLeft";
      const mac = isMacPlatform(navigator.platform);
      const boundary =
        mac && event.metaKey
          ? event.key === "ArrowLeft" || event.key === "ArrowRight"
            ? "lineboundary"
            : event.key === "ArrowUp" || event.key === "ArrowDown"
              ? "documentboundary"
              : null
          : !event.metaKey && (event.key === "Home" || event.key === "End")
            ? "lineboundary"
            : null;
      if (boundary && !event.altKey && !event.ctrlKey && !event.isComposing) {
        if (readCallbacks().isNavigationShortcut?.(event)) {
          return false;
        }
        const selection = window.getSelection();
        if (
          selection?.anchorNode &&
          view.dom.contains(selection.anchorNode) &&
          typeof selection.modify === "function"
        ) {
          event.preventDefault();
          event.stopPropagation();
          const backward =
            event.key === "Home" || event.key === "ArrowUp" || event.key === backArrow;
          selection.modify(
            event.shiftKey ? "extend" : "move",
            backward ? "backward" : "forward",
            boundary,
          );
          if (selection.anchorNode && selection.focusNode) {
            const tr = view.state.tr.setSelection(
              TextSelection.create(
                view.state.doc,
                view.posAtDOM(selection.anchorNode, selection.anchorOffset),
                view.posAtDOM(selection.focusNode, selection.focusOffset),
              ),
            );
            // A marker has two caret stops at one document position. Keep
            // the outer stop when native navigation reaches a boundary.
            if (richText && tr.selection.empty) {
              const { $head } = tr.selection;
              tr.setStoredMarks((backward ? $head.nodeBefore : $head.nodeAfter)?.marks ?? []);
            }
            view.dispatch(tr.scrollIntoView());
          }
          return true;
        }
      }
      if (
        ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key) &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.isComposing &&
        view.state.selection.empty
      ) {
        const { $from } = view.state.selection;
        const direction = event.key === "ArrowUp" || event.key === backArrow ? -1 : 1;
        const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
        // At document edges, Up/Down may cross markers without changing position; record the stop to
        // preserve the caret.
        const atDocumentEdge =
          $from.pos ===
          (direction === -1
            ? TextSelection.atStart(view.state.doc).from
            : TextSelection.atEnd(view.state.doc).to);
        // Visit the styled edge's other stop before a chip so the plain stop stays reachable.
        const step =
          horizontal || atDocumentEdge ? stepCaretAcrossStyledEdge(view.state, direction) : null;
        if (step) {
          event.preventDefault();
          event.stopPropagation();
          view.dispatch(step);
          return true;
        }
        const adjacent = direction === -1 ? $from.nodeBefore : $from.nodeAfter;
        if (horizontal && adjacent?.type.name.startsWith("composer-")) {
          event.preventDefault();
          event.stopPropagation();
          view.dispatch(
            view.state.tr
              .setSelection(
                TextSelection.create(view.state.doc, $from.pos + direction * adjacent.nodeSize),
              )
              .scrollIntoView(),
          );
          return true;
        }
      }
      // Native tab order skips citation comment buttons inside the editor.
      if (
        event.key === "Tab" &&
        event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        view.state.selection.empty
      ) {
        const { $from } = view.state.selection;
        const citation = $from.nodeBefore;
        if (citation?.type.name === "composer-citation") {
          const chip = view.nodeDOM($from.pos - citation.nodeSize);
          const commentButton =
            chip instanceof HTMLElement
              ? chip.querySelector<HTMLElement>("[data-citation-comment-trigger]")
              : null;
          if (commentButton) {
            event.preventDefault();
            event.stopPropagation();
            commentButton.focus();
            return true;
          }
        }
      }
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        return true;
      }
      if (
        event.key === "Tab" &&
        !event.metaKey &&
        !event.ctrlKey &&
        selectionInOneCodeBlock(view.state)
      ) {
        event.preventDefault();
        event.stopPropagation();
        return indentCodeBlock(view.state, event.shiftKey ? "out" : "in", (tr) =>
          view.dispatch(tr),
        );
      }
      if (
        event.key === "Enter" &&
        richText &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.isComposing
      ) {
        if (selectionInOneCodeBlock(view.state)) {
          event.preventDefault();
          event.stopPropagation();
          const dispatch = (tr: typeof view.state.tr) => view.dispatch(tr.scrollIntoView());
          return (
            exitCodeBlockOnClosingFence(view.state, dispatch) ||
            exitCodeBlockOnTrailingBlankLines(view) ||
            indentedNewlineInCodeBlock(view.state, dispatch) ||
            newlineInCode(view.state, dispatch)
          );
        }
        if (convertCodeFenceOnEnter(view.state, (tr) => view.dispatch(tr))) {
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
      }
      const handler = readCallbacks().onCommandKeyDown;
      if (event.key === "Enter") {
        const instance = (view.dom as TiptapEditorHTMLElement).editor;
        const isTaskItem = richText && (instance?.isActive("taskItem") ?? false);
        const isListItem = richText && (instance?.isActive("listItem") ?? false);
        const handled = handler?.("Enter", event, isTaskItem || isListItem) ?? false;
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
        event.preventDefault();
        if (
          (isTaskItem || isListItem) &&
          instance &&
          splitOrLiftListItem(instance, collapseShownMarkdownSource)
        ) {
          return true;
        }
        if (
          richText &&
          instance &&
          hasAncestor(view.state.selection.$from, "blockquote") &&
          view.state.selection.$from.parent.content.size === 0 &&
          instance.commands.lift("blockquote")
        ) {
          return true;
        }
        // Parse shown Markdown first, or the split leaves each half with one delimiter.
        if (instance) {
          return instance
            .chain()
            .command(collapseShownMarkdownSource)
            .command(({ state, dispatch }) => splitBlockKeepMarks(state, dispatch))
            .scrollIntoView()
            .run();
        }
        return splitBlockKeepMarks(view.state, (tr) => {
          view.dispatch(tr.scrollIntoView());
        });
      }
      if (!handler) return false;
      const handled = handler(event.key, event);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
      }
      return handled;
    },
  };
}
