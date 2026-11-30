import type { Editor } from "@tiptap/core";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextClipboardHtml,
} from "@exodus/shared/composerContextClipboard";
import { collectInlineContextIds } from "~/lib/composerContextReferences";
import { serializeSelection } from "../doc/composerDocSerialization";

import type { JSONContent, TiptapEditorHTMLElement } from "@tiptap/core";
import type { ComposerContextClipboardFragment } from "@exodus/contracts/content";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorProps, EditorView } from "@tiptap/pm/view";
import { pastedPathQueryLength } from "~/domains/interaction/editor/composer-logic";
import { collapseShownMarkdownSource } from "../doc/composer-markdown-source";
import { MARKDOWN_SOURCE_MARK } from "../doc/composer-rich-text";
import {
  collectComposerPromptInlineTokens,
  selectionTouchesMentionBoundary,
} from "../doc/composer-editor-mentions";
import {
  buildTiptapContent,
  type IsKnownModel,
  type SkillMeta,
} from "../doc/composer-rich-text-doc";
import { flatToMarkdown, pmToFlat, serializeEditorDoc } from "../doc/composerDocSerialization";
import { surroundSelectionWithMark } from "../doc/composerInlineFormatting";
import { markAsClipboardEdit } from "../doc/composer-undo-grouping";
import { hasAncestor } from "./composerKeyboard";
import {
  importPastedComposerText,
  readPastedComposerContext,
  readPastedPlainText,
} from "../composerInlineTokenPaste";

const SURROUND_CLOSE: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "'": "'",
  '"': '"',
  "“": "”",
  "`": "`",
  "<": ">",
  "«": "»",
  "*": "*",
  _: "_",
};

function isInCodeBlock(view: EditorView): boolean {
  return view.state.selection.$from.parent.type.spec.code === true;
}

export function composerTextInput(
  richText: boolean,
  literalText: boolean,
  skillLabelFor: (name: string) => SkillMeta | null,
  isKnownModel: IsKnownModel,
  readCallbacks: () => {
    importContextFragment?:
      | ((fragment: ComposerContextClipboardFragment) => ReadonlyMap<string, string>)
      | undefined;
    readThreadTitle?: ((ref: ScopedThreadRef) => string | undefined) | undefined;
    isPathQueryActive?: (() => boolean) | undefined;
  },
): Pick<EditorProps, "handleTextInput" | "handlePaste"> {
  return {
    handleTextInput: (view, from, to, text) => {
      if (literalText || view.composing || text.length !== 1) return false;
      const closer = SURROUND_CLOSE[text];
      const { selection } = view.state;
      // Compose preedit updates replace a range even without a user selection.
      if (
        !closer ||
        !(selection instanceof TextSelection) ||
        selection.empty ||
        selection.from !== from ||
        selection.to !== to
      ) {
        return false;
      }
      // Do not wrap chips, atoms, or styled text; default replacement preserves marks.
      // Shown Markdown source is plain text, so typed delimiters wrap it.
      let touchesSpecial = false;
      view.state.doc.nodesBetween(from, to, (node) => {
        if (
          (node.isAtom && node.isInline && !node.isText) ||
          (node.isText && node.marks.some((mark) => mark.type.name !== MARKDOWN_SOURCE_MARK))
        ) {
          touchesSpecial = true;
          return false;
        }
        return true;
      });
      if (touchesSpecial) return false;
      const map = serializeEditorDoc(view.state.doc);
      const startMd = flatToMarkdown(map, pmToFlat(map, from));
      const endMd = flatToMarkdown(map, pmToFlat(map, to));
      if (selectionTouchesMentionBoundary(map.value, startMd, endMd)) return false;
      const markTr = surroundSelectionWithMark(view.state, from, to, text);
      if (markTr) {
        view.dispatch(markTr);
        return true;
      }
      const tr = view.state.tr.insertText(closer, to).insertText(text, from);
      tr.setSelection(TextSelection.create(tr.doc, from + text.length, to + text.length));
      view.dispatch(tr);
      return true;
    },
    handlePaste: (view, event) => {
      const clipboardData = event.clipboardData;
      if (!clipboardData) return false;
      if (
        clipboardData.files.length > 0 &&
        (literalText ||
          !readPastedComposerContext(clipboardData, readCallbacks().readThreadTitle)?.records
            .length)
      )
        return false;
      const pastedText = readPastedPlainText(clipboardData);
      if (!pastedText) return false;
      event.preventDefault();
      // Paste verbatim inside fences; markdown parsing would split blocks and create unsupported chips.
      if (isInCodeBlock(view)) {
        const { from, to } = view.state.selection;
        view.dispatch(
          markAsClipboardEdit(
            view.state.tr.insertText(pastedText, from, to),
            "paste",
          ).scrollIntoView(),
        );
        return true;
      }
      // Shown Markdown source is parsed when the caret leaves, so paste one line into it as text.
      const sourceType = view.state.schema.marks[MARKDOWN_SOURCE_MARK];
      const { from: pasteFrom, to: pasteTo, $from: $pasteFrom } = view.state.selection;
      if (
        sourceType?.isInSet($pasteFrom.marks()) &&
        !pastedText.includes("\n") &&
        collectComposerPromptInlineTokens(`${pastedText}\n`).length === 0
      ) {
        view.dispatch(
          markAsClipboardEdit(
            view.state.tr.insertText(pastedText, pasteFrom, pasteTo),
            "paste",
          ).scrollIntoView(),
        );
        return true;
      }
      const importFragment = readCallbacks().importContextFragment;
      let text =
        !literalText && importFragment
          ? importPastedComposerText(clipboardData, importFragment, readCallbacks().readThreadTitle)
          : pastedText;
      const tokens = literalText ? [] : collectComposerPromptInlineTokens(`${text}\n`);
      const isChip = (token: (typeof tokens)[number] | undefined) =>
        token?.type === "mention" ||
        token?.type === "bot-mention" ||
        (token?.type === "skill" && skillLabelFor(token.value) !== null) ||
        (token?.type === "model" && isKnownModel(token.instanceId, token.model));
      const lastToken = tokens.at(-1);
      if (isChip(lastToken) && lastToken?.end === text.length) {
        text += " ";
      }
      if (isChip(tokens[0]) && tokens[0]?.start === 0) {
        const map = serializeEditorDoc(view.state.doc);
        const offset = flatToMarkdown(map, pmToFlat(map, view.state.selection.from));
        if (offset > 0 && !/\s/.test(map.value[offset - 1]!)) text = ` ${text}`;
      }
      const { $from } = view.state.selection;
      const lineBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\uFFFC");
      const literalLength = literalText
        ? 0
        : pastedPathQueryLength(lineBefore, text, readCallbacks().isPathQueryActive?.());
      const editorInstance = (view.dom as TiptapEditorHTMLElement).editor;
      if (editorInstance) {
        const $paste = view.state.selection.$from;
        const nested = ["listItem", "taskItem", "blockquote"].some((name) =>
          hasAncestor($paste, name),
        );
        insertMarkdownParagraphs(
          text,
          skillLabelFor,
          { styling: richText, blocks: !nested, literalText, literalLength, isKnownModel },
          (content) => {
            editorInstance
              .chain()
              .command(({ tr }) => {
                markAsClipboardEdit(tr, "paste");
                return true;
              })
              // Pasted chips and lines would split shown Markdown, so parse it first.
              .command(collapseShownMarkdownSource)
              .insertContent(content)
              .command(({ tr }) => {
                // Move after a pasted rule so the next keystroke cannot replace it; add a trailing line
                // if needed.
                const { selection } = tr;
                if (!(selection instanceof NodeSelection) || !selection.node.isBlock) {
                  return true;
                }
                if (!tr.doc.resolve(selection.to).nodeAfter?.isTextblock) {
                  tr.insert(selection.to, tr.doc.type.schema.nodes.paragraph!.create());
                }
                tr.setSelection(TextSelection.create(tr.doc, selection.to + 1));
                return true;
              })
              .run();
          },
        );
        editorInstance.view.dispatch(editorInstance.state.tr.scrollIntoView());
      }
      return true;
    },
  };
}

/** Split newlines into paragraphs; trailing hard breaks render no visible line. */
function insertMarkdownParagraphs(
  value: string,
  skillLabelFor: (name: string) => SkillMeta | null,
  options: {
    styling: boolean;
    blocks?: boolean;
    literalText?: boolean;
    literalLength?: number;
    isKnownModel?: IsKnownModel;
  },
  insertContent: (content: JSONContent[] | JSONContent) => void,
): void {
  const blocks = buildTiptapContent(value, skillLabelFor, options);
  if (blocks.length === 1 && blocks[0]?.type === "paragraph") {
    const inline = (blocks[0]?.content ?? []) as JSONContent[];
    if (inline.length === 0) return;
    insertContent(inline);
    return;
  }
  insertContent(blocks as JSONContent[]);
}

export function copyOrCutComposerSelection(
  event: React.ClipboardEvent,
  cut: boolean,
  editor: Editor | null,
  literalText: boolean,
  build: ((contextIds: ReadonlyArray<string>) => string | null) | undefined,
) {
  if (!editor || (cut && !editor.isEditable)) return;
  const clipboardData = event.clipboardData;
  const { from, to } = editor.state.selection;
  if (from === to) return;
  const text = serializeSelection(editor.state.doc, from, to);
  const contextIds = literalText ? [] : Array.from(new Set(collectInlineContextIds(text)));
  const fragment = contextIds.length > 0 ? build?.(contextIds) : null;
  event.preventDefault();
  clipboardData.setData("text/plain", text);
  if (fragment) {
    clipboardData.setData(COMPOSER_CONTEXT_CLIPBOARD_MIME, fragment);
    clipboardData.setData("text/html", encodeComposerContextClipboardHtml(text, fragment));
  }
  if (cut) {
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        markAsClipboardEdit(tr, "cut");
        return true;
      })
      .deleteSelection()
      .run();
  }
}
