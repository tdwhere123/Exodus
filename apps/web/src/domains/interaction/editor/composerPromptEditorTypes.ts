import type {
  AssistantCitation,
  ComposerContextClipboardFragment,
} from "@exodus/contracts/content";
import type { ScopedThreadRef, ServerProviderSkill } from "@exodus/contracts/host";
import type { JSONContent } from "@tiptap/core";
import type { ReactNode } from "react";
import type { AssistantCitationSourceAnchor } from "~/domains/conversation/markdown/pipeline/markdownFindContext";
import type { BotMention } from "./doc/botMention";
import type { ComposerAttachmentInsertion } from "./doc/composerAttachmentInsertion";
import type { IsKnownModel } from "./doc/composer-rich-text-doc";

export type ComposerInlinePresentationProps = {
  renderFileMention?: (path: string) => ReactNode;
  renderModelMention?: (model: { instanceId: string; model: string; source: string }) => ReactNode;
  renderSkill?: (skill: {
    label: string;
    description: string | null;
    skill: ServerProviderSkill | undefined;
  }) => ReactNode;
  renderContextReference?: (reference: {
    kind: string;
    contextId: string;
    label: string;
  }) => ReactNode;
  renderCitation?: (input: {
    citation: AssistantCitation;
    commentEditor: {
      open: boolean;
      sourceAnchor?: AssistantCitationSourceAnchor | undefined;
      onOpenChange: (open: boolean) => void;
      onCancel?: () => void;
      onSave: (comment: string) => boolean;
      onDraftChange: (comment: string) => void;
      onSaveAndSend: (comment: string) => boolean;
      onRestoreFocus: () => void;
    };
  }) => ReactNode;
};

export type CitationInsertedSpaces = { before: boolean; after: boolean };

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
