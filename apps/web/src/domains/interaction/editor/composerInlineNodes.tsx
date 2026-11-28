import { Node } from "@tiptap/core";
import { ReactNodeViewRenderer, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import type { AssistantCitation } from "@exodus/contracts/content";
import type { ServerProviderSkill } from "@exodus/contracts/host";
import { isProviderSkillUserInvocable } from "@exodus/client-runtime/execution";
import { formatProviderSkillDisplayName } from "@exodus/shared/inlineSkills";
import {
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@exodus/shared/assistantCitations";
import {
  createContext,
  use,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { basenameOfPath } from "~/pierre-icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { SkillMeta } from "./doc/composer-rich-text-doc";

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

export const ComposerInlinePresentation = createContext<ComposerInlinePresentationProps>({});
export const SILENT_SELECTION_META = "composerSilentSelection";

function InlineLabel({ children, title }: { children: ReactNode; title?: string | undefined }) {
  const label = (
    <span className="rounded-(--ex-radius-control) bg-(--ex-surface-subtle) px-1.5 text-(color:--ex-text)">
      {children}
    </span>
  );
  return title ? (
    <Tooltip>
      <TooltipTrigger render={label} />
      <TooltipPopup side="top">{title}</TooltipPopup>
    </Tooltip>
  ) : (
    label
  );
}

export type CitationInsertedSpaces = { before: boolean; after: boolean };

export type OpenCitationComment = {
  key: string;
  sourceAnchor?: AssistantCitationSourceAnchor;
  removeOnCancel?: CitationInsertedSpaces;
};

export const ComposerCitationCommentContext = createContext<{
  openComment: OpenCitationComment | null;
  onOpenChange: (citeKey: string, open: boolean) => void;
  onDraftChange: (citeKey: string, comment: string) => void;
  onSubmitAndSend: () => boolean;
}>({
  openComment: null,
  onOpenChange: () => {},
  onDraftChange: () => {},
  onSubmitAndSend: () => false,
});

export const RichComposerSkillsContext = createContext<ReadonlyArray<ServerProviderSkill>>([]);

const CHIP_NODE_SELECTION_CLASS_NAME =
  "relative inline-flex min-w-0 max-w-full select-none items-baseline data-[composer-chip-selected]:after:pointer-events-none data-[composer-chip-selected]:after:absolute data-[composer-chip-selected]:after:inset-0 data-[composer-chip-selected]:after:rounded-sm data-[composer-chip-selected]:after:bg-(--ex-accent) data-[composer-chip-selected]:after:opacity-30 data-[composer-chip-selected]:after:content-['']";

const ComposerMentionExtension = Node.create({
  name: "composer-mention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      path: { default: "" },
      source: { default: "" },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-composer-mention]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", { "data-composer-mention": "", ...HTMLAttributes }];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ComposerMentionNodeView);
  },
});

function ComposerMentionNodeView({ node }: NodeViewProps) {
  const { renderFileMention } = use(ComposerInlinePresentation);
  const path = String(node.attrs.path);
  return (
    <NodeViewWrapper
      as="span"
      className={CHIP_NODE_SELECTION_CLASS_NAME}
      data-composer-mention-chip="true"
    >
      {renderFileMention ? (
        renderFileMention(path)
      ) : (
        <InlineLabel>{basenameOfPath(path)}</InlineLabel>
      )}
    </NodeViewWrapper>
  );
}

const ComposerSkillExtension = Node.create({
  name: "composer-skill",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      skillName: { default: "" },
      skillLabel: { default: "" },
      skillDescription: { default: null },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-composer-skill]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", { "data-composer-skill": "", ...HTMLAttributes }];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ComposerSkillNodeView);
  },
});

function ComposerModelNodeView({ node }: NodeViewProps) {
  const { renderModelMention } = use(ComposerInlinePresentation);
  const { instanceId, model, source } = node.attrs as {
    instanceId: string;
    model: string;
    source: string;
  };
  return (
    <NodeViewWrapper as="span" className={CHIP_NODE_SELECTION_CLASS_NAME}>
      {renderModelMention ? (
        renderModelMention({ instanceId, model, source })
      ) : (
        <InlineLabel>{model}</InlineLabel>
      )}
    </NodeViewWrapper>
  );
}

/** `model:<instance>/<model>` from the `@` menu; `source` is the exact prompt text. */
const ComposerModelExtension = Node.create({
  name: "composer-model",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      instanceId: { default: "" },
      model: { default: "" },
      source: { default: "" },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-composer-model]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", { "data-composer-model": "", ...HTMLAttributes }];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ComposerModelNodeView);
  },
});

/** Chip presentation for `$name`, or null when the provider does not offer it to users. */
export function composerSkillMeta(
  skills: ReadonlyArray<ServerProviderSkill>,
  name: string,
): SkillMeta | null {
  const skill = skills.find(
    (candidate) => candidate.name === name && isProviderSkillUserInvocable(candidate),
  );
  if (!skill) return null;
  const shortDescription = skill.shortDescription?.trim();
  return {
    label: formatProviderSkillDisplayName(skill),
    description: shortDescription || skill.description?.trim() || null,
  };
}

function ComposerSkillNodeView({ node }: NodeViewProps) {
  const { renderSkill } = use(ComposerInlinePresentation);
  const skills = use(RichComposerSkillsContext);
  const skillName = (node.attrs.skillName as string) ?? "";
  const skillDescription = (node.attrs.skillDescription as string | null) ?? null;
  const skill = skills.find(
    (candidate) => candidate.name === skillName && isProviderSkillUserInvocable(candidate),
  );
  // The node outlives a provider switch, so its stored label can be another provider's.
  const skillLabel = skill
    ? formatProviderSkillDisplayName(skill)
    : (node.attrs.skillLabel as string) || skillName;
  return (
    <NodeViewWrapper as="span" className={CHIP_NODE_SELECTION_CLASS_NAME}>
      {renderSkill ? (
        renderSkill({ label: skillLabel, description: skillDescription, skill })
      ) : (
        <InlineLabel title={skillDescription ?? undefined}>{skillLabel}</InlineLabel>
      )}
    </NodeViewWrapper>
  );
}

const ComposerCitationExtension = Node.create({
  name: "composer-citation",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      citation: { default: null },
      source: { default: "" },
      citeKey: { default: "" },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-composer-citation]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", { "data-composer-citation": "", ...HTMLAttributes }];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ComposerCitationNodeView);
  },
});

function ComposerCitationNodeView({ node, editor, getPos }: NodeViewProps) {
  const { renderCitation } = use(ComposerInlinePresentation);
  const commentContext = use(ComposerCitationCommentContext);
  const citation = node.attrs.citation as AssistantCitation;
  const citeKey = node.attrs.citeKey as string;
  const commentTarget =
    commentContext.openComment?.key === citeKey ? commentContext.openComment : null;

  const nodePos = () => {
    const pos = typeof getPos === "function" ? getPos() : null;
    return typeof pos === "number" ? pos : null;
  };

  const onSaveComment = (comment: string): boolean => {
    if (!editor.isEditable) return false;
    const pos = nodePos();
    if (pos === null) return false;
    const current = editor.state.doc.nodeAt(pos);
    if (!current || current.type.name !== "composer-citation") return false;
    const currentCitation = current.attrs.citation as AssistantCitation;
    const next = withAssistantCitationComment(currentCitation, comment);
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, {
      ...current.attrs,
      citation: next,
      source: serializeAssistantCitation(next),
    });
    editor.view.dispatch(tr);
    return true;
  };

  const removeOnCancel = commentTarget?.removeOnCancel;
  const onRemove = () => {
    if (!removeOnCancel) return;
    const pos = nodePos();
    if (pos === null) return;
    const { doc } = editor.state;
    const current = doc.nodeAt(pos);
    if (!current) return;
    const end = pos + current.nodeSize;
    const from = removeOnCancel.before && doc.textBetween(pos - 1, pos) === " " ? pos - 1 : pos;
    const to = removeOnCancel.after && doc.textBetween(end, end + 1) === " " ? end + 1 : end;
    // A read-only composer (dictation) can still receive a new citation, so Cancel must undo it.
    const chain = editor.chain();
    (editor.isEditable ? chain.focus() : chain).deleteRange({ from, to }).run();
  };

  const sentRef = useRef(false);
  const onRestoreFocus = () => {
    const sent = sentRef.current;
    sentRef.current = false;
    if (!editor.isEditable) return;
    const pos = nodePos();
    const current = pos === null ? null : editor.state.doc.nodeAt(pos);
    if (pos === null || current?.type.name !== "composer-citation") {
      if (sent) editor.view.focus();
      return;
    }
    // The send's controlled rewrite may still be pending; emitting this caret move would restore the old prompt.
    editor
      .chain()
      .setMeta(SILENT_SELECTION_META, sent)
      .focus(pos + current.nodeSize)
      .run();
  };

  return (
    <NodeViewWrapper
      as="span"
      className={CHIP_NODE_SELECTION_CLASS_NAME}
      contentEditable={false}
      spellCheck={false}
      data-composer-citation-chip="true"
      onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => {
        if (
          !editor.isEditable ||
          event.key !== "Tab" ||
          event.shiftKey ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          !(event.target instanceof HTMLElement) ||
          event.target.dataset.citationCommentTrigger === undefined
        ) {
          return;
        }
        event.preventDefault();
        onRestoreFocus();
      }}
    >
      {renderCitation ? (
        renderCitation({
          citation,
          commentEditor: {
            open: commentTarget !== null,
            sourceAnchor: commentTarget?.sourceAnchor,
            onOpenChange: (open) => {
              if (open && !editor.isEditable) return;
              commentContext.onOpenChange(citeKey, open);
            },
            ...(removeOnCancel ? { onCancel: onRemove } : {}),
            onSave: onSaveComment,
            onDraftChange: (comment) => commentContext.onDraftChange(citeKey, comment),
            onSaveAndSend: (comment) => {
              if (!onSaveComment(comment)) return false;
              sentRef.current = commentContext.onSubmitAndSend();
              return true;
            },
            onRestoreFocus,
          },
        })
      ) : (
        <InlineLabel>{citation.text}</InlineLabel>
      )}
    </NodeViewWrapper>
  );
}

const ComposerContextReferenceExtension = Node.create({
  name: "composer-context-reference",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      kind: { default: "" },
      contextId: { default: "" },
      label: { default: "" },
      source: { default: "" },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-composer-context-reference]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", { "data-composer-context-reference": "", ...HTMLAttributes }];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ComposerContextReferenceNodeView);
  },
});

function ComposerContextReferenceNodeView({ node, editor, getPos }: NodeViewProps) {
  const { renderContextReference } = use(ComposerInlinePresentation);
  const label = String(node.attrs.label);
  return (
    <NodeViewWrapper
      as="span"
      className={CHIP_NODE_SELECTION_CLASS_NAME}
      onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => {
        // Paste and drop still add chips while dictation makes the editor read-only; a focused chip removes itself.
        if (
          editor.isEditable ||
          (event.key !== "Backspace" && event.key !== "Delete") ||
          !(event.target instanceof globalThis.Node) ||
          !event.currentTarget.contains(event.target)
        ) {
          return;
        }
        const pos = typeof getPos === "function" ? getPos() : null;
        if (typeof pos !== "number") return;
        event.preventDefault();
        editor.commands.deleteRange({ from: pos, to: pos + node.nodeSize });
      }}
    >
      {renderContextReference ? (
        renderContextReference({
          kind: String(node.attrs.kind),
          contextId: String(node.attrs.contextId),
          label,
        })
      ) : (
        <InlineLabel>{label}</InlineLabel>
      )}
    </NodeViewWrapper>
  );
}

export const ComposerInlineNodeExtensions = [
  ComposerMentionExtension,
  ComposerSkillExtension,
  ComposerModelExtension,
  ComposerCitationExtension,
  ComposerContextReferenceExtension,
];
