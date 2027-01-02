import { T, useGT } from "gt-react";
import { ArrowDown, X } from "~/ui/icons";
import { observeBreathDot, observeBreathOpacity } from "~/ui/motion/syncedBreath";
import { Button } from "~/ui/primitives/button";
import type { ActiveFileWriter, FileEditSummary } from "./fileEditHighlights";
import { FileWriterAvatar } from "./FileWriterBanner";
import { WriterDiffStats } from "./WriterDiffStats";
import "./writer-status.css";

export { buildFileEditSummaryPatch, type FileEditSummary } from "./fileEditHighlights";
export { useFileWriterRecap, usePreviewWriterRecap } from "./useFileWriterRecap";

export interface ActiveWriterVeilProps {
  readonly active: boolean;
  readonly writer: ActiveFileWriter;
  readonly editSummary?: FileEditSummary | null | undefined;
  readonly onJumpToChange?: (() => void) | undefined;
  readonly onStopWriter?: () => void;
  readonly onTakeover?: () => void;
  readonly onUnlockEditing?: () => void;
  readonly className?: string;
}

export function ActiveWriterVeil({
  active,
  writer,
  editSummary,
  onJumpToChange,
  onStopWriter,
  onTakeover,
  onUnlockEditing,
  className,
}: ActiveWriterVeilProps) {
  const gt = useGT();
  if (!active) return null;

  return (
    <div data-slot="active-writer-veil" className={className}>
      <div data-slot="writer-edge-progress" ref={observeBreathOpacity} aria-hidden="true" />
      <div data-slot="writer-pill" data-ex-glass="dropdown">
        <FileWriterAvatar writer={writer} />
        <span data-slot="writer-beacon" ref={observeBreathDot} aria-hidden="true" />
        <span data-slot="writer-pill-label" role="status">
          {gt("{name} is editing this file", { name: writer.name })}
        </span>
        {editSummary && (
          <WriterDiffStats added={editSummary.addedLines} removed={editSummary.removedLines} />
        )}
        {onJumpToChange && editSummary?.firstChangedLine != null && (
          <Button size="xs" variant="ghost" onClick={onJumpToChange}>
            <ArrowDown size={12} aria-hidden="true" />
            {gt("Line {line}", { line: editSummary.firstChangedLine })}
          </Button>
        )}
        {onTakeover && (
          <Button size="xs" variant="secondary" onClick={onTakeover}>
            <T>Interrupt and take over</T>
          </Button>
        )}
        {onStopWriter && (
          <Button size="xs" variant="ghost" onClick={onStopWriter}>
            <T>Stop</T>
          </Button>
        )}
        {onUnlockEditing && (
          <Button size="xs" variant="secondary" onClick={onUnlockEditing}>
            <T>Edit anyway</T>
          </Button>
        )}
      </div>
    </div>
  );
}

export interface WriterEditRecapProps {
  readonly writer: ActiveFileWriter;
  readonly summary: FileEditSummary;
  readonly comparing?: boolean;
  readonly onJumpToChange?: (() => void) | undefined;
  readonly onToggleCompare?: (() => void) | undefined;
  readonly onDismiss: () => void;
  readonly className?: string;
}

export function WriterEditRecap({
  writer,
  summary,
  comparing = false,
  onJumpToChange,
  onToggleCompare,
  onDismiss,
  className,
}: WriterEditRecapProps) {
  const gt = useGT();
  return (
    <div data-slot="writer-recap" className={className}>
      <div data-slot="writer-pill" data-settled="true" data-ex-glass="dropdown">
        <FileWriterAvatar writer={writer} running={false} />
        <span data-slot="writer-pill-label" role="status">
          {gt("{name} updated this file", { name: writer.name })}
        </span>
        <WriterDiffStats added={summary.addedLines} removed={summary.removedLines} />
        {onJumpToChange && summary.firstChangedLine != null && (
          <Button size="xs" variant="ghost" onClick={onJumpToChange}>
            <ArrowDown size={12} aria-hidden="true" />
            {gt("Line {line}", { line: summary.firstChangedLine })}
          </Button>
        )}
        {onToggleCompare && (
          <Button size="xs" variant="secondary" onClick={onToggleCompare}>
            {comparing ? <T>Close</T> : <T>Compare diff</T>}
          </Button>
        )}
        <Button size="icon-xs" variant="ghost-muted" aria-label={gt("Dismiss")} onClick={onDismiss}>
          <X size={13} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
