import { T, useGT } from "gt-react";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { ChatCircle, Lock, LockOpen, UserCircle, Warning } from "~/ui/icons";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { Button } from "~/ui/primitives/button";
import type { ActiveFileWriter } from "./fileEditHighlights";
import "./writer-status.css";

export type { ActiveFileWriter } from "./fileEditHighlights";

interface FileWriterBannerProps {
  activeWriter?: ActiveFileWriter;
  hideActiveWriterRow?: boolean;
  conflict?: { summary?: string };
  editingUnlocked?: boolean;
  onStopWriter?: () => void;
  onTakeover?: () => void;
  onUnlockEditing?: () => void;
  onRelockEditing?: () => void;
  onCompareDiff?: () => void;
  onReloadFile?: () => void;
  onOverwriteFile?: () => void;
  onBringToConversation?: () => void;
}

export function FileWriterAvatar({
  writer,
  running = true,
}: {
  writer: ActiveFileWriter;
  running?: boolean;
}) {
  if (writer.kind === "worker") {
    return (
      <WorkerAvatar
        size="xs"
        running={running}
        model={writer.model}
        {...(writer.responsibleBotPortraitSrc && {
          responsibleBotPortraitSrc: writer.responsibleBotPortraitSrc,
        })}
        {...(writer.responsibleBotName && { responsibleBotName: writer.responsibleBotName })}
      />
    );
  }
  return writer.portraitSrc ? (
    <span data-slot="file-writer-portrait" aria-hidden="true">
      <PortraitStage src={writer.portraitSrc} size={18} />
    </span>
  ) : (
    <UserCircle size={18} aria-hidden />
  );
}

function WriterNotice({
  activeWriter: writer,
  editingUnlocked,
  onStopWriter,
  onTakeover,
  onUnlockEditing,
  onRelockEditing,
}: FileWriterBannerProps & {
  activeWriter: ActiveFileWriter;
}) {
  const gt = useGT();
  return (
    <>
      <span data-slot="file-writer-message" role="status">
        <FileWriterAvatar writer={writer} />
        {editingUnlocked ? <LockOpen size={13} aria-hidden /> : <Lock size={13} aria-hidden />}
        <span>
          {editingUnlocked
            ? gt("{name} is editing this file · Editing unlocked", { name: writer.name })
            : gt("{name} is editing this file · Read-only", { name: writer.name })}
        </span>
      </span>
      {onTakeover && (
        <Button variant="secondary" size="micro" onClick={onTakeover}>
          <T>Interrupt and take over</T>
        </Button>
      )}
      {onStopWriter && (
        <Button variant="ghost" size="micro" onClick={onStopWriter}>
          <T>Stop</T>
        </Button>
      )}
      {editingUnlocked
        ? onRelockEditing && (
            <Button variant="ghost" size="micro" onClick={onRelockEditing}>
              <Lock size={13} aria-hidden />
              <T>Re-lock</T>
            </Button>
          )
        : onUnlockEditing && (
            <Button variant="ghost" size="micro" onClick={onUnlockEditing}>
              <LockOpen size={13} aria-hidden />
              <T>Edit anyway</T>
            </Button>
          )}
    </>
  );
}

export function FileWriterBanner(props: FileWriterBannerProps) {
  const {
    activeWriter,
    conflict,
    onCompareDiff,
    onReloadFile,
    onOverwriteFile,
    onBringToConversation,
  } = props;
  const visibleWriter =
    props.hideActiveWriterRow && !props.editingUnlocked ? undefined : activeWriter;
  if (!visibleWriter && !conflict && !onBringToConversation) return null;
  return (
    <div
      data-slot="file-writer-banner"
      data-state={conflict ? "conflict" : visibleWriter ? "writer" : "reference"}
    >
      {conflict ? (
        <>
          <span data-slot="file-writer-message" role="alert">
            <Warning size={15} aria-hidden />
            <span>
              <T>File changed on disk</T>
              {conflict.summary && <> · {conflict.summary}</>}
            </span>
          </span>
          {onCompareDiff && (
            <Button variant="ghost" size="micro" onClick={onCompareDiff}>
              <T>Compare diff</T>
            </Button>
          )}
          {onReloadFile && (
            <Button variant="secondary" size="micro" onClick={onReloadFile}>
              <T>Reload latest</T>
            </Button>
          )}
          {onOverwriteFile && (
            <Button variant="ghost-destructive" size="micro" onClick={onOverwriteFile}>
              <T>Overwrite</T>
            </Button>
          )}
        </>
      ) : (
        visibleWriter && <WriterNotice {...props} activeWriter={visibleWriter} />
      )}
      {onBringToConversation && (
        <Button variant="ghost" size="micro" onClick={onBringToConversation}>
          <ChatCircle size={13} aria-hidden />
          <T>Reference in chat</T>
        </Button>
      )}
    </div>
  );
}

export { AiOperationTakeoverBar } from "./AiOperationTakeoverBar";
export type { AiOperationTakeoverBarProps, AiTakeoverPhase } from "./AiOperationTakeoverBar";
export { DraftProposalReviewBar } from "./DraftProposalReview";

export { TaskDraftProposalReview, matchTimelineTaskDraftReview } from "./DraftProposalReview";
