import { T, useGT } from "gt-react";
import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { ChatCircle, Lock, LockOpen, UserCircle, Warning } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import "./writer-status.css";

interface FileWriterBannerProps {
  activeWriter?: {
    kind: "bot" | "worker";
    name: string;
    portraitSrc?: string;
    responsibleBotPortraitSrc?: string;
    responsibleBotName?: string;
  };
  conflict?: { summary?: string };
  editingUnlocked?: boolean;
  onStopWriter?: () => void;
  onUnlockEditing?: () => void;
  onRelockEditing?: () => void;
  onCompareDiff?: () => void;
  onReloadFile?: () => void;
  onOverwriteFile?: () => void;
  onBringToConversation?: () => void;
}

function WriterNotice({
  activeWriter: writer,
  editingUnlocked,
  onStopWriter,
  onUnlockEditing,
  onRelockEditing,
}: FileWriterBannerProps & {
  activeWriter: NonNullable<FileWriterBannerProps["activeWriter"]>;
}) {
  const gt = useGT();
  return (
    <>
      <span data-slot="file-writer-message" role="status">
        {writer.kind === "worker" ? (
          <WorkerAvatar
            size="xs"
            running
            {...(writer.responsibleBotPortraitSrc && {
              responsibleBotPortraitSrc: writer.responsibleBotPortraitSrc,
            })}
            {...(writer.responsibleBotName && { responsibleBotName: writer.responsibleBotName })}
          />
        ) : writer.portraitSrc ? (
          <img data-slot="file-writer-portrait" src={writer.portraitSrc} alt="" />
        ) : (
          <UserCircle size={18} aria-hidden />
        )}
        {editingUnlocked ? <LockOpen size={13} aria-hidden /> : <Lock size={13} aria-hidden />}
        <span>
          {editingUnlocked
            ? gt("{name} is editing this file · Editing unlocked", { name: writer.name })
            : gt("{name} is editing this file · Read-only", { name: writer.name })}
        </span>
      </span>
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
  if (!activeWriter && !conflict && !onBringToConversation) return null;
  return (
    <div
      data-slot="file-writer-banner"
      data-state={conflict ? "conflict" : activeWriter ? "writer" : "reference"}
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
            <Button variant="ghost" size="micro" onClick={onReloadFile}>
              <T>Reload latest</T>
            </Button>
          )}
          {onOverwriteFile && (
            <Button variant="ghost" size="micro" onClick={onOverwriteFile}>
              <T>Overwrite</T>
            </Button>
          )}
        </>
      ) : (
        activeWriter && <WriterNotice {...props} activeWriter={activeWriter} />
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
