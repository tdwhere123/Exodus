import { T, useGT } from "gt-react";
import { Button } from "~/ui/primitives/button";
import { FileWriterAvatar, type ActiveFileWriter } from "./FileWriterBanner";
import "./writer-status.css";

export interface ActiveWriterVeilProps {
  readonly active: boolean;
  readonly writer: ActiveFileWriter;
  readonly onStopWriter?: () => void;
  readonly onTakeover?: () => void;
  readonly onUnlockEditing?: () => void;
  readonly className?: string;
}

export function ActiveWriterVeil({
  active,
  writer,
  onStopWriter,
  onTakeover,
  onUnlockEditing,
  className,
}: ActiveWriterVeilProps) {
  const gt = useGT();
  if (!active) return null;

  return (
    <div data-slot="active-writer-veil" className={className}>
      <div data-slot="writer-mist" aria-hidden="true" />
      <div data-slot="writer-pill" data-ex-glass="dropdown" className="rounded-full">
        <FileWriterAvatar writer={writer} />
        <span data-slot="writer-beacon" aria-hidden="true" />
        <span data-slot="writer-pill-label" role="status">
          {gt("{name} is editing this file", { name: writer.name })}
        </span>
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
