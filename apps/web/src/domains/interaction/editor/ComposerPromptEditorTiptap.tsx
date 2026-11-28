import {
  isCaretOnVisualEdge,
  selectMarkdownOffset,
  scrollEditorCaretIntoView,
  revealCaretInEditor,
} from "./input/editorCaret";
import { composerKeyboard } from "./input/composerKeyboard";
import { composerTextInput, copyOrCutComposerSelection } from "./input/composerTextInput";
import { findChildren, type JSONContent } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { type Transaction } from "@tiptap/pm/state";
import type {
  AssistantCitation,
  ComposerContextClipboardFragment,
} from "@exodus/contracts/content";
import type { ServerProviderSkill, ScopedThreadRef } from "@exodus/contracts/host";
import {
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@exodus/shared/assistantCitations";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  expandCollapsedComposerCursor,
} from "~/composer-logic";
import { useStableCallback } from "~/hooks/useStableCallback";
import { collapseShownMarkdownSource } from "./doc/composer-markdown-source";
import {
  buildDocJson,
  skillChipReplacements,
  type IsKnownModel,
} from "./doc/composer-rich-text-doc";
import { flatToMarkdown, pmToFlat, serializeEditorDoc } from "./doc/composerDocSerialization";
import { collectInlineContextIds } from "~/lib/composerContextReferences";
import { cn } from "~/ui/cn";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { resolveAssistantCitationCommentDismissal } from "./assistantCitationCommentDismissal";
import { didComposerSelectionChangeVisibly } from "./doc/composerSelection";
import {
  captureComposerAttachmentInsertion,
  type ComposerAttachmentInsertion,
} from "./doc/composerAttachmentInsertion";
import { handleEditorPageScrollKeyDown } from "./editorPageScroll";
import { PLAIN_TEXT_EXTENSIONS, RICH_TEXT_EXTENSIONS } from "./composerExtensions";
import {
  ComposerInlinePresentation,
  ComposerCitationCommentContext,
  RichComposerSkillsContext,
  SILENT_SELECTION_META,
  composerSkillMeta,
  type ComposerInlinePresentationProps,
  type CitationInsertedSpaces,
  type OpenCitationComment,
} from "./composerInlineNodes";
import { BOT_MENTION_NODE_NAME, type BotMention } from "./doc/botMention";
import "./composerEditor.css";

export interface ComposerPromptEditorHandle {
  focus: () => void;
  insertBotMention: (mention: BotMention) => boolean;
  readRichDoc: () => JSONContent | undefined;
  focusAt: (cursor: number) => void;
  focusAtEnd: () => void;
  readSelectionRange: () => { start: number; end: number };
  captureAttachmentInsertion: () => ComposerAttachmentInsertion | undefined;
  requestCitationComment: (request: ComposerCitationCommentRequest) => void;
  readSnapshot: () => {
    value: string;
    cursor: number;
    expandedCursor: number;
    contextIds: string[];
  };
  isCaretOnVisualEdge: (edge: "start" | "end") => boolean;
}

export interface ComposerPromptEditorProps {
  draftKey?: string;
  value: string;
  richDoc?: JSONContent | undefined;
  cursor: number;
  richTextEnabled?: boolean;
  literalText?: boolean;
  hasContext?: boolean;
  inlinePresentation?: ComposerInlinePresentationProps;
  isKnownModel?: IsKnownModel;
  isFormattingShortcutReserved?: (event: KeyboardEvent) => boolean;
  isNavigationShortcut?: (event: KeyboardEvent) => boolean;
  readThreadTitle?: (ref: ScopedThreadRef) => string | undefined;
  buildContextClipboardFragment?:
    | ((contextIds: ReadonlyArray<string>) => string | null)
    | undefined;
  importContextFragment?:
    | ((fragment: ComposerContextClipboardFragment) => ReadonlyMap<string, string>)
    | undefined;
  skills: ReadonlyArray<ServerProviderSkill>;
  disabled: boolean;
  placeholder: string;
  /** Rendered after the placeholder text, such as a key hint. */
  placeholderSuffix?: ReactNode;
  ariaLabel?: string | undefined;
  suggestionListId?: string | undefined;
  activeSuggestionId?: string | undefined;
  isPathQueryActive?: () => boolean;
  containerClassName?: string;
  className?: string;
  placeholderClassName?: string;
  onChange: (
    nextValue: string,
    nextCursor: number,
    expandedCursor: number,
    cursorAdjacentToMention: boolean,
    contextIds: string[],
    /** False when only the caret or selection moved. */
    textChanged: boolean,
    /** True when the change came from undo or redo. */
    fromHistory?: boolean,
  ) => void;
  onRichDocChange?: (value: string, richDoc: JSONContent) => void;
  onVisibleSelectionChange?: () => void;
  onCommandKeyDown?: (key: string, event: KeyboardEvent, isTaskItem?: boolean) => boolean;
  onPageScrollKeyDown?: (key: "PageUp" | "PageDown") => void;
  onPageScrollKeyUp?: (key: string) => void;
  onPageScrollRelease?: () => void;
  onCitationSubmitAndSend?: () => boolean;
  /** Saves unsaved citation text into replacedValue when a controlled rewrite replaces the document. */
  onCitationDraftSave?: (replacedValue: string, savedValue: string) => void;
  onPaste: React.ClipboardEventHandler<HTMLElement>;
  editorRef: React.RefObject<ComposerPromptEditorHandle | null>;
}

export type ComposerCitationCommentRequest = {
  previousValue: string;
  value: string;
  citationStart: number;
  sourceAnchor: AssistantCitationSourceAnchor;
  insertedSpaces: CitationInsertedSpaces;
};

type TiptapEditor = NonNullable<ReturnType<typeof useEditor>>;

function replaceSkillChips(
  editor: TiptapEditor,
  replacements: ReturnType<typeof skillChipReplacements>,
): void {
  const transaction = editor.state.tr.setMeta("addToHistory", false);
  for (const { from, to, node } of replacements) transaction.replaceWith(from, to, node);
  editor.view.dispatch(transaction);
}

export function ComposerPromptEditorTiptap(props: ComposerPromptEditorProps) {
  const restoreFocusRef = useRef(false);
  const { onChange: onPromptChange } = props;
  const [selection, setSelection] = useState<{
    value: string;
    cursor: number;
    expandedCursor: number;
  } | null>(null);
  const onChange: ComposerPromptEditorProps["onChange"] = (
    value,
    cursor,
    expandedCursor,
    ...rest
  ) => {
    setSelection({ value, cursor, expandedCursor });
    onPromptChange(value, cursor, expandedCursor, ...rest);
  };
  // Changing text mode remounts the editor. Its collapsed cursor cannot represent
  // a caret inside unknown `$name` text, so retain the exact Markdown offset here.
  return (
    <ComposerPromptEditorTiptapInner
      key={`${props.draftKey ?? ""}:${props.literalText ? "literal" : props.richTextEnabled ? "rich" : "plain"}`}
      {...props}
      restoreFocusRef={restoreFocusRef}
      initialExpandedCursor={
        selection?.value === props.value && selection.cursor === props.cursor
          ? selection.expandedCursor
          : expandCollapsedComposerCursor(props.value, props.cursor, props.literalText)
      }
      onChange={onChange}
    />
  );
}

function ComposerPromptEditorTiptapInner(
  props: ComposerPromptEditorProps & {
    initialExpandedCursor: number;
    restoreFocusRef: RefObject<boolean>;
  },
) {
  const {
    value,
    richDoc,
    cursor,
    richTextEnabled,
    literalText = false,
    hasContext,
    inlinePresentation,
    isKnownModel: knownModel,
    isFormattingShortcutReserved,
    isNavigationShortcut,
    readThreadTitle,
    buildContextClipboardFragment,
    importContextFragment,
    skills,
    disabled,
    placeholder,
    ariaLabel,
    suggestionListId,
    activeSuggestionId,
    isPathQueryActive,
    containerClassName,
    className,
    placeholderClassName,
    placeholderSuffix,
    onChange,
    onRichDocChange,
    onVisibleSelectionChange,
    onCommandKeyDown,
    onPageScrollKeyDown,
    onPageScrollKeyUp,
    onPageScrollRelease,
    onCitationSubmitAndSend,
    onCitationDraftSave,
    onPaste,
    editorRef,
    restoreFocusRef,
  } = props;
  const richText = !literalText && (richTextEnabled ?? false);
  const clampEditorCursor = (text: string, position: number) =>
    literalText
      ? Math.max(
          0,
          Math.min(text.length, Number.isFinite(position) ? Math.floor(position) : text.length),
        )
      : clampCollapsedComposerCursor(text, position);
  const expandEditorCursor = (text: string, position: number) =>
    literalText ? position : expandCollapsedComposerCursor(text, position);

  const latestValueRef = useRef(value);
  // The editor config is built once, so its handlers reach the current callbacks through here.
  const readCallbacks = useStableCallback(() => ({
    onChange,
    onRichDocChange,
    onVisibleSelectionChange,
    onCommandKeyDown,
    isPathQueryActive,
    importContextFragment,
    isFormattingShortcutReserved,
    isNavigationShortcut,
    readThreadTitle,
  }));

  // Keep catalog changes out of the controlled-value effect.
  const skillLabelFor = useStableCallback((name: string) => composerSkillMeta(skills, name));
  const isKnownModel = useStableCallback(
    (instanceId: string, model: string) => knownModel?.(instanceId, model) ?? false,
  );

  const initialCursor = clampEditorCursor(value, cursor);
  const initialExpandedCursor = Math.max(0, Math.min(value.length, props.initialExpandedCursor));
  const snapshotRef = useRef({
    value,
    cursor: initialCursor,
    expandedCursor: initialExpandedCursor,
    contextIds: literalText ? [] : collectInlineContextIds(value),
  });
  const selectionRangeRef = useRef({ start: initialExpandedCursor, end: initialExpandedCursor });
  const isApplyingControlledUpdateRef = useRef(false);
  const appliedRichDocRef = useRef<JSONContent | undefined>(undefined);
  const hasAppliedControlledSelectionRef = useRef(false);
  const citationRequestRef = useRef<ComposerCitationCommentRequest | null>(null);
  const [openCitation, setOpenCitation] = useState<OpenCitationComment | null>(null);
  const citationDraftRef = useRef<{ key: string; comment: string } | null>(null);
  const [isEmpty, setIsEmpty] = useState(value.length === 0);

  const citationCommentActions = {
    openComment: openCitation,
    onOpenChange: (nodeKey: string, open: boolean) => {
      if (!open && citationDraftRef.current?.key === nodeKey) citationDraftRef.current = null;
      setOpenCitation((current) => {
        if (open) {
          if (current?.key === nodeKey) return current;
          return { key: nodeKey };
        }
        return current?.key === nodeKey ? null : current;
      });
    },
    onDraftChange: (nodeKey: string, comment: string) => {
      citationDraftRef.current = { key: nodeKey, comment };
    },
    onSubmitAndSend: onCitationSubmitAndSend ?? (() => false),
  };

  const handleEditorChange = (
    updated: TiptapEditor,
    transaction: Transaction,
    documentUpdated: boolean,
  ) => {
    const map = serializeEditorDoc(updated.state.doc);
    const contextIds = literalText ? [] : [...map.contextIds];
    const { from, to } = updated.state.selection;
    const fromFlat = pmToFlat(map, from);
    const toFlat = pmToFlat(map, to);
    const nextValue = map.value;
    const nextExpandedCursor = Math.max(
      0,
      Math.min(map.value.length, flatToMarkdown(map, fromFlat)),
    );
    const nextCursor = collapseExpandedComposerCursor(map.value, nextExpandedCursor, literalText);
    const nextSelectionRange = {
      start: Math.min(nextExpandedCursor, flatToMarkdown(map, toFlat)),
      end: Math.max(nextExpandedCursor, flatToMarkdown(map, toFlat)),
    };
    const previousSelectionRange = selectionRangeRef.current;
    selectionRangeRef.current = nextSelectionRange;
    setIsEmpty(nextValue.length === 0);
    const previousSnapshot = snapshotRef.current;
    const snapshotChanged = !(
      previousSnapshot.value === nextValue &&
      previousSnapshot.cursor === nextCursor &&
      previousSnapshot.expandedCursor === nextExpandedCursor &&
      previousSnapshot.contextIds.length === contextIds.length &&
      previousSnapshot.contextIds.every((id, index) => id === contextIds[index])
    );
    if (isApplyingControlledUpdateRef.current || transaction.getMeta(SILENT_SELECTION_META)) return;
    const callbacks = readCallbacks();
    if (richText && documentUpdated && callbacks.onRichDocChange) {
      callbacks.onRichDocChange(nextValue, updated.getJSON());
    }
    if (!snapshotChanged) {
      if (didComposerSelectionChangeVisibly(previousSelectionRange, nextSelectionRange)) {
        readCallbacks().onVisibleSelectionChange?.();
      }
      return;
    }
    // Ignore selection-only updates while a controlled rewrite is pending to avoid overwriting the new
    // prompt.
    if (previousSnapshot.value === nextValue && nextValue !== latestValueRef.current) {
      return;
    }
    snapshotRef.current = {
      value: nextValue,
      cursor: nextCursor,
      expandedCursor: nextExpandedCursor,
      contextIds,
    };
    const inCodeBlock = updated.state.selection.$from.parent.type.spec.code === true;
    const suppressTrigger =
      literalText ||
      inCodeBlock ||
      [updated.state.selection.$from.nodeBefore, updated.state.selection.$from.nodeAfter].some(
        (node) => node?.isInline && node.isAtom && !node.isText && node.type.name !== "hardBreak",
      );
    callbacks.onChange(
      nextValue,
      nextCursor,
      nextExpandedCursor,
      suppressTrigger,
      contextIds,
      previousSnapshot.value !== nextValue,
      isHistoryTransaction(transaction),
    );
  };

  const editorAttributes = {
    class: cn(
      "composer-tiptap -m-1 block max-h-52 min-h-[calc(2lh+--spacing(2))] overflow-y-auto p-1 whitespace-pre-wrap wrap-break-word bg-transparent leading-relaxed text-(color:--ex-text) focus:outline-none",
      className,
    ),
    "data-testid": "composer-editor",
    "data-composer-rich-text": richText ? "true" : "false",
    role: "textbox",
    "aria-multiline": "true",
    ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
    ...(disabled ? { "aria-readonly": "true" } : {}),
    ...(!disabled && suggestionListId
      ? {
          "aria-autocomplete": "list",
          "aria-haspopup": "listbox",
          ...(activeSuggestionId
            ? {
                "aria-controls": suggestionListId,
                "aria-activedescendant": activeSuggestionId,
              }
            : {}),
        }
      : {}),
    "aria-placeholder": placeholder,
  };

  const editor = useEditor(
    {
      extensions: richText ? RICH_TEXT_EXTENSIONS : PLAIN_TEXT_EXTENSIONS,
      content:
        (richText ? richDoc : undefined) ??
        buildDocJson(value, (name) => composerSkillMeta(skills, name), {
          styling: richText,
          literalText,
          isKnownModel: isKnownModel,
        }),
      editable: !disabled,
      editorProps: {
        attributes: editorAttributes,
        ...composerKeyboard(richText, readCallbacks),
        ...composerTextInput(richText, literalText, skillLabelFor, isKnownModel, readCallbacks),
      },
      onUpdate: ({ editor: updated, transaction }) => {
        // Undo can restore a chip for a skill or model the environment no longer offers.
        if (!literalText && isHistoryTransaction(transaction)) {
          const stale = skillChipReplacements(
            updated.state.doc,
            skillLabelFor,
            isKnownModel,
          ).filter(({ node }) => node.isText);
          if (stale.length > 0) {
            replaceSkillChips(updated, stale);
            return;
          }
        }
        handleEditorChange(updated, transaction, true);
      },
      onSelectionUpdate: ({ editor: updated, transaction }) => {
        handleEditorChange(updated, transaction, false);
      },
    },
    [],
  );

  const resumeEditingFocusRef = useRef(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- preserves native selection focus across temporarily making the editor read-only for dictation
  useEffect(() => {
    if (!editor) return;
    if (disabled && editor.isEditable) resumeEditingFocusRef.current = editor.view.hasFocus();
    editor.setEditable(!disabled);
    if (!resumeEditingFocusRef.current) return;

    const editorDom = editor.view.dom;
    const ownerDocument = editorDom.ownerDocument;
    if (disabled) {
      const cancelFocusRestore = (event: FocusEvent) => {
        if (!event.composedPath().includes(editorDom)) {
          resumeEditingFocusRef.current = false;
        }
      };
      ownerDocument.addEventListener("focusin", cancelFocusRestore, true);
      return () => ownerDocument.removeEventListener("focusin", cancelFocusRestore, true);
    }

    resumeEditingFocusRef.current = false;
    if (
      ownerDocument.activeElement === ownerDocument.body ||
      ownerDocument.activeElement === editorDom
    ) {
      editor.view.focus();
    }
  }, [disabled, editor]);

  // Push attributes before layout measurements; Tiptap updates them later in a passive effect.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- pushes DOM attributes into the ProseMirror view before layout measurements read them
  useLayoutEffect(() => {
    if (!editor?.isInitialized) return;
    editor.view.setProps({ attributes: editorAttributes });
  }, [editor, editorAttributes]);

  const readSnapshot = () => {
    const snapshot = snapshotRef.current;
    if (!editor) return snapshot;
    const map = serializeEditorDoc(editor.state.doc);
    const { from, to } = editor.state.selection;
    const fromFlat = pmToFlat(map, from);
    const expandedCursor = Math.max(0, Math.min(map.value.length, flatToMarkdown(map, fromFlat)));
    const next: typeof snapshot = {
      value: map.value,
      cursor: collapseExpandedComposerCursor(map.value, expandedCursor, literalText),
      expandedCursor,
      contextIds: literalText ? [] : [...map.contextIds],
    };
    const toFlat = pmToFlat(map, to);
    selectionRangeRef.current = {
      start: Math.min(next.expandedCursor, flatToMarkdown(map, toFlat)),
      end: Math.max(next.expandedCursor, flatToMarkdown(map, toFlat)),
    };
    snapshotRef.current = next;
    return next;
  };

  // Save citation drafts before controlled rewrites unmount their node views.
  const saveCitationDraft = useEffectEvent((current: TiptapEditor, replacedValue: string) => {
    const draft = citationDraftRef.current;
    citationDraftRef.current = null;
    if (!draft || !onCitationDraftSave) return;
    const [target] = findChildren(
      current.state.doc,
      (node) => node.type.name === "composer-citation" && node.attrs.citeKey === draft.key,
    );
    if (!target) return;
    const { node, pos } = target;
    const citation = node.attrs.citation as AssistantCitation;
    const dismissal = resolveAssistantCitationCommentDismissal({
      reason: "none",
      draft: draft.comment,
      savedComment: citation.comment,
    });
    if (dismissal.kind !== "commit") return;
    const next = withAssistantCitationComment(citation, dismissal.comment);
    current.view.dispatch(
      current.state.tr
        .setNodeMarkup(pos, undefined, {
          ...node.attrs,
          citation: next,
          source: serializeAssistantCitation(next),
        })
        .setMeta("addToHistory", false),
    );
    onCitationDraftSave(replacedValue, serializeEditorDoc(current.state.doc).value);
  });

  // The one place the controlled value reaches the editor. Imperative handlers compare against
  // the committed value, so it is recorded here even before the editor exists.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- writes the controlled value and cursor into the Tiptap document before paint
  useLayoutEffect(() => {
    latestValueRef.current = value;
    if (!editor) return;
    const initialSelection = !hasAppliedControlledSelectionRef.current;
    hasAppliedControlledSelectionRef.current = true;
    const normalizedCursor = clampEditorCursor(value, cursor);
    const previousSnapshot = snapshotRef.current;
    const incomingDoc = richText && appliedRichDocRef.current !== richDoc ? richDoc : undefined;
    appliedRichDocRef.current = richDoc;
    const changedDoc =
      incomingDoc !== undefined && !editor.state.doc.eq(editor.schema.nodeFromJSON(incomingDoc));
    if (
      !changedDoc &&
      !initialSelection &&
      previousSnapshot.value === value &&
      previousSnapshot.cursor === normalizedCursor
    ) {
      return;
    }
    const normalizedExpandedCursor = initialSelection
      ? initialExpandedCursor
      : expandEditorCursor(value, normalizedCursor);
    snapshotRef.current = {
      value,
      cursor: normalizedCursor,
      expandedCursor: normalizedExpandedCursor,
      contextIds: collectInlineContextIds(value),
    };
    selectionRangeRef.current = {
      start: normalizedExpandedCursor,
      end: normalizedExpandedCursor,
    };
    setIsEmpty(value.length === 0);
    const rootElement = editor.view.dom;
    const isFocused = Boolean(rootElement && document.activeElement === rootElement);
    if (!changedDoc && !initialSelection && previousSnapshot.value === value && !isFocused) return;

    isApplyingControlledUpdateRef.current = true;
    const pendingCitation =
      citationRequestRef.current?.value === value ? citationRequestRef.current : null;
    if (changedDoc || previousSnapshot.value !== value) {
      saveCitationDraft(editor, previousSnapshot.value);
      editor.commands.setContent(
        incomingDoc ??
          buildDocJson(value, skillLabelFor, { styling: richText, literalText, isKnownModel }),
        {
          emitUpdate: false,
        },
      );
    }
    selectMarkdownOffset(editor, value, normalizedExpandedCursor);
    const map = serializeEditorDoc(editor.state.doc);
    if (isFocused) scrollEditorCaretIntoView(editor);
    // A redraw later in this commit drops the editor's scroll offset, so reveal on the next frame.
    else if (initialSelection) {
      window.requestAnimationFrame(() => {
        if (!editor.isDestroyed) revealCaretInEditor(editor);
      });
    }
    if (pendingCitation) {
      citationRequestRef.current = null;
      const target = map.runs.find(
        (run) =>
          run.kind === "token" &&
          run.nodeName === "composer-citation" &&
          run.mdStart === pendingCitation.citationStart,
      );
      if (target) {
        const node = editor.state.doc.nodeAt(target.pmPos);
        const citeKey = (node?.attrs as { citeKey?: string } | undefined)?.citeKey;
        if (citeKey) {
          setOpenCitation({
            key: citeKey,
            sourceAnchor: pendingCitation.sourceAnchor,
            removeOnCancel: pendingCitation.insertedSpaces,
          });
        }
      }
    }
    queueMicrotask(() => {
      isApplyingControlledUpdateRef.current = false;
    });
  }, [
    clampEditorCursor,
    cursor,
    editor,
    expandEditorCursor,
    initialExpandedCursor,
    literalText,
    richDoc,
    richText,
    skillLabelFor,
    isKnownModel,
    value,
  ]);

  // Reconcile loaded or switched provider skills and models without rebuilding citation node views.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- replaces skill and model chip nodes in the Tiptap document when the provider skill or model list loads or changes
  useEffect(() => {
    if (!editor || literalText) return;
    const replacements = skillChipReplacements(
      editor.state.doc,
      (name) => composerSkillMeta(skills, name),
      knownModel,
    );
    if (replacements.length > 0) replaceSkillChips(editor, replacements);
  }, [editor, literalText, knownModel, skills]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- restores ProseMirror focus and caret scroll when the keyed editor remounts, capturing focus on teardown
  useLayoutEffect(() => {
    if (!editor) return;
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      editor.view.focus();
      scrollEditorCaretIntoView(editor);
    }
    return () => {
      // Capture focus before the keyed editor's DOM is removed.
      restoreFocusRef.current = editor.view.hasFocus();
    };
  }, [editor, restoreFocusRef]);

  const focusAt = (nextCursor: number, exactExpandedCursor?: number) => {
    if (!editor) return;
    // view.focus() writes selection immediately; bare DOM focus waits 20ms and can misplace fast dictation.
    editor.view.focus();
    if (snapshotRef.current.value !== latestValueRef.current) return;
    const boundedCursor = clampEditorCursor(snapshotRef.current.value, nextCursor);
    const expandedCursor =
      exactExpandedCursor ?? expandEditorCursor(snapshotRef.current.value, boundedCursor);
    selectMarkdownOffset(editor, snapshotRef.current.value, expandedCursor);
    scrollEditorCaretIntoView(editor);
    if (boundedCursor === snapshotRef.current.cursor) return;
    snapshotRef.current = {
      value: snapshotRef.current.value,
      cursor: boundedCursor,
      expandedCursor,
      contextIds: snapshotRef.current.contextIds,
    };
    selectionRangeRef.current = {
      start: snapshotRef.current.expandedCursor,
      end: snapshotRef.current.expandedCursor,
    };
    readCallbacks().onChange(
      snapshotRef.current.value,
      boundedCursor,
      snapshotRef.current.expandedCursor,
      literalText,
      snapshotRef.current.contextIds,
      false,
    );
  };

  useImperativeHandle(
    editorRef,
    () => ({
      focus: () => {
        // The collapsed cursor cannot say where inside `$name` text a caret
        // sits, so restoring the caret passes along its exact offset.
        focusAt(snapshotRef.current.cursor, snapshotRef.current.expandedCursor);
      },
      focusAt: (cursor) => focusAt(cursor),
      focusAtEnd: () => {
        focusAt(
          literalText
            ? snapshotRef.current.value.length
            : collapseExpandedComposerCursor(
                snapshotRef.current.value,
                snapshotRef.current.value.length,
              ),
        );
      },
      readSelectionRange: () => {
        readSnapshot();
        return selectionRangeRef.current;
      },
      insertBotMention: (mention) => {
        if (
          literalText ||
          !editor?.isEditable ||
          !mention.label.trim() ||
          editor.isActive("codeBlock")
        )
          return false;
        return editor
          .chain()
          .focus()
          .command(collapseShownMarkdownSource)
          .insertContent({ type: BOT_MENTION_NODE_NAME, attrs: mention })
          .run();
      },
      readRichDoc: () => editor?.getJSON(),
      captureAttachmentInsertion: () =>
        editor ? captureComposerAttachmentInsertion(editor) : undefined,
      requestCitationComment: (request) => {
        citationRequestRef.current = request;
        if (!editor) return;
        const map = serializeEditorDoc(editor.state.doc);
        if (map.value !== request.value) return;
        const target = map.runs.find(
          (run) =>
            run.kind === "token" &&
            run.nodeName === "composer-citation" &&
            run.mdStart === request.citationStart,
        );
        if (!target) return;
        const node = editor.state.doc.nodeAt(target.pmPos);
        const citeKey = (node?.attrs as { citeKey?: string } | undefined)?.citeKey;
        if (citeKey) {
          citationRequestRef.current = null;
          setOpenCitation({
            key: citeKey,
            sourceAnchor: request.sourceAnchor,
            removeOnCancel: request.insertedSpaces,
          });
        }
      },
      readSnapshot,
      isCaretOnVisualEdge: (edge) => isCaretOnVisualEdge(editor, readSnapshot(), edge),
    }),
    [editor, focusAt, literalText, readSnapshot],
  );

  return (
    <RichComposerSkillsContext value={skills}>
      <ComposerInlinePresentation value={inlinePresentation ?? {}}>
        <ComposerCitationCommentContext value={citationCommentActions}>
          <div
            className={cn(
              "relative grid grid-cols-[minmax(0,1fr)] font-(family-name:--font-composer,var(--ex-font-sans)) text-(length:--font-size-prompt,var(--ex-text-body)) max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)",
              containerClassName,
            )}
          >
            <EditorContent
              editor={editor}
              className="col-start-1 row-start-1"
              onKeyDown={(event) =>
                handleEditorPageScrollKeyDown(event, onPageScrollKeyDown, onPageScrollRelease)
              }
              onKeyUp={(event) => onPageScrollKeyUp?.(event.key)}
              onBlur={onPageScrollRelease}
              onPasteCapture={onPaste}
              onCopyCapture={(event) =>
                copyOrCutComposerSelection(
                  event,
                  false,
                  editor,
                  literalText,
                  buildContextClipboardFragment,
                )
              }
              onCutCapture={(event) =>
                copyOrCutComposerSelection(
                  event,
                  true,
                  editor,
                  literalText,
                  buildContextClipboardFragment,
                )
              }
            />
            {isEmpty && !hasContext && placeholder ? (
              <div
                className={cn(
                  "pointer-events-none relative col-start-1 row-start-1 leading-relaxed text-(color:--ex-text-muted)",
                  placeholderClassName,
                )}
              >
                {placeholder}
                {placeholderSuffix}
              </div>
            ) : null}
          </div>
        </ComposerCitationCommentContext>
      </ComposerInlinePresentation>
    </RichComposerSkillsContext>
  );
}
