import { detectComposerTrigger } from "@exodus/shared/composerTrigger";
import { useGT } from "gt-react";
import { useState, type RefObject } from "react";
import { ComposerMentionTextarea } from "./ComposerMentionTextarea";
import { ComposerMentionPopover } from "../ComposerControls";
import { handleComposerTextareaKeyDown } from "../composerSendState";
import { applyComposerTriggerSelection, buildComposerTriggerCandidates } from "../composerTriggers";
import { extractClipboardImageFiles } from "../../controls/attachments/composerAttachments";
import type { InteractionTargetStore } from "../../target/interactionTargetStore";
import type { ExodusComposerProps } from "../composerTypes";

type EditorProps = Pick<
  ExodusComposerProps,
  | "target"
  | "mentionBots"
  | "mentionPaths"
  | "skills"
  | "slashCommands"
  | "pullRequests"
  | "readOnlyReason"
  | "sendShortcut"
  | "onCursorOffsetChange"
  | "onSelectMentionFile"
> & {
  store: InteractionTargetStore;
  hostRef: RefObject<HTMLDivElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  recordOnly: boolean;
  inputId: string;
  resolvedPlaceholder: string;
  isInputDisabled: boolean;
  stageFiles: (files: readonly File[]) => void;
  onEdit: () => void;
  handleSend: () => void;
};

export function ComposerEditor({
  target,
  mentionBots = [],
  mentionPaths = [],
  skills,
  slashCommands,
  pullRequests,
  readOnlyReason,
  sendShortcut,
  onCursorOffsetChange,
  onSelectMentionFile,
  store,
  hostRef,
  textareaRef,
  text,
  recordOnly,
  inputId,
  resolvedPlaceholder,
  isInputDisabled,
  stageFiles,
  onEdit,
  handleSend,
}: EditorProps) {
  const gt = useGT();
  const conversationId = target?.conversationId ?? null;
  const draftSession = store.getSession();
  const [cursorState, setCursorState] = useState<{
    readonly conversationId: string;
    readonly offset: number;
  } | null>(null);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [highlightedMentionIndex, setHighlightedMentionIndex] = useState(0);
  const activeCursor =
    conversationId !== null && cursorState?.conversationId === conversationId
      ? Math.min(cursorState.offset, text.length)
      : text.length;
  const activeTrigger =
    !recordOnly && conversationId !== null && text.length > 0
      ? detectComposerTrigger(text, activeCursor)
      : null;
  const triggerKey =
    activeTrigger !== null && conversationId !== null
      ? `${conversationId}:${activeTrigger.kind}:${activeTrigger.rangeStart}`
      : null;
  const triggerCandidates = buildComposerTriggerCandidates({
    trigger: activeTrigger,
    bots: mentionBots,
    activeRoomMemberBotIds: target?.kind === "room" ? target.activeMemberBotIds : undefined,
    paths: mentionPaths,
    projectId: target?.projectId ?? null,
    slashCommands,
    skills,
    pullRequests,
  });
  const mentionOpen =
    activeTrigger !== null &&
    triggerKey !== dismissedTriggerKey &&
    triggerCandidates.length > 0 &&
    !isInputDisabled;
  const handleSelectMention = (index: number) => {
    if (conversationId === null || activeTrigger === null) return;
    const candidate = triggerCandidates[index];
    if (!candidate) return;
    const updated = applyComposerTriggerSelection({
      store,
      conversationId,
      text,
      trigger: activeTrigger,
      candidate,
    });
    setCursorState({ conversationId, offset: updated.cursor });
    onCursorOffsetChange?.(updated.cursor);
    setHighlightedMentionIndex(0);
    onEdit();
    if (candidate.kind === "file") onSelectMentionFile?.(candidate);
    textareaRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <ComposerMentionTextarea
        id={inputId}
        textareaRef={textareaRef}
        value={text}
        cursor={activeCursor}
        mentionOpen={mentionOpen}
        disabled={isInputDisabled}
        readOnly={Boolean(readOnlyReason)}
        ariaLabel={gt("Message composer")}
        ariaExpanded={mentionOpen}
        placeholder={resolvedPlaceholder}
        rows={2}
        onPaste={(event) => {
          if (isInputDisabled || readOnlyReason || draftSession !== store.getSession()) return;
          const pastedImages = extractClipboardImageFiles(event.clipboardData);
          if (pastedImages.length === 0) return;
          event.preventDefault();
          stageFiles(pastedImages);
        }}
        onValueChange={(nextValue, nextCursor) => {
          if (conversationId === null) return;
          store.setDraftText(
            conversationId,
            nextValue,
            undefined,
            target?.kind === "main" ? target.expectedVersion : undefined,
          );
          setCursorState({ conversationId, offset: nextCursor });
          onCursorOffsetChange?.(nextCursor);
          setDismissedTriggerKey(null);
          setHighlightedMentionIndex(0);
          onEdit();
        }}
        onCursorChange={(nextOffset) => {
          if (conversationId === null) return;
          setCursorState({ conversationId, offset: nextOffset });
          onCursorOffsetChange?.(nextOffset);
        }}
        onCommandKeyDown={(event) => {
          handleComposerTextareaKeyDown({
            event,
            sendShortcut,
            composing: event.isComposing || event.keyCode === 229,
            mentionOpen,
            mentionCount: triggerCandidates.length,
            highlightedIndex: highlightedMentionIndex,
            onMoveHighlight: (delta) =>
              setHighlightedMentionIndex((previous) => {
                const count = triggerCandidates.length;
                return count === 0 ? 0 : (previous + delta + count) % count;
              }),
            onSelectMention: handleSelectMention,
            onCloseMentions: () => setDismissedTriggerKey(triggerKey),
            onSubmit: () => handleSend(),
          });
        }}
      />

      <ComposerMentionPopover
        open={mentionOpen}
        anchorRef={hostRef}
        candidates={triggerCandidates}
        highlightedIndex={highlightedMentionIndex}
        onSelectMention={handleSelectMention}
      />
    </>
  );
}
