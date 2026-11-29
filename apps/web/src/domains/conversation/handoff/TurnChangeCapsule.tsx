import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { CaretDown, GitBranch, GitDiff } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";

import "./handoff.css";

interface FileChange {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

interface TurnChangeCapsuleProps {
  readonly fileCount: number;
  readonly additions: number;
  readonly deletions: number;
  readonly workspaceCopyLabel?: string;
  readonly onOpenDiff: (path?: string) => void;
  readonly files?: readonly FileChange[];
}

function DiffCounts({
  additions,
  deletions,
}: Pick<TurnChangeCapsuleProps, "additions" | "deletions">) {
  return (
    <span data-slot="turn-change-counts">
      <span data-lines="added">+{additions}</span>
      <span data-lines="removed">−{deletions}</span>
    </span>
  );
}

function DiffProportionBar({
  additions,
  deletions,
}: Pick<TurnChangeCapsuleProps, "additions" | "deletions">) {
  if (additions <= 0 && deletions <= 0) return null;
  return (
    <span data-slot="turn-change-bar" aria-hidden="true">
      {additions > 0 && <span data-bar="added" style={{ flexGrow: additions }} />}
      {deletions > 0 && <span data-bar="removed" style={{ flexGrow: deletions }} />}
    </span>
  );
}

export function TurnChangeCapsule({
  fileCount,
  additions,
  deletions,
  workspaceCopyLabel,
  onOpenDiff,
  files,
}: TurnChangeCapsuleProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (fileCount === 0) return null;

  const hasFiles = Boolean(files?.length);
  const countLabel = fileCount === 1 ? gt("1 file") : gt("{count} files", { count: fileCount });

  return (
    <div data-slot="turn-change-shell">
      <div data-slot="turn-change">
        <div data-slot="turn-change-meta">
          {hasFiles ? (
            <button
              type="button"
              data-slot="turn-change-toggle"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen((current) => !current)}
            >
              <GitDiff size={14} aria-hidden="true" />
              <span>{countLabel}</span>
              <CaretDown data-slot="turn-change-caret" size={11} aria-hidden="true" />
            </button>
          ) : (
            <span data-slot="turn-change-label">
              <GitDiff size={14} aria-hidden="true" />
              <span>{countLabel}</span>
            </span>
          )}
          <DiffCounts additions={additions} deletions={deletions} />
          {workspaceCopyLabel && (
            <span data-slot="turn-change-copy">
              <GitBranch size={11} aria-hidden="true" />
              <span>{workspaceCopyLabel}</span>
            </span>
          )}
        </div>
        <button
          type="button"
          data-slot="turn-change-action"
          data-action="view-diff"
          onClick={() => onOpenDiff()}
        >
          <T>View diff</T>
        </button>
      </div>
      {hasFiles ? (
        <RevealDisclosure id={listId} open={open}>
          <ul data-slot="turn-change-files" role="list" aria-label={gt("Changed files")}>
            {files?.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  data-slot="turn-change-file"
                  onClick={() => onOpenDiff(file.path)}
                >
                  <span data-slot="turn-change-file-path">{file.path}</span>
                  <span data-slot="turn-change-file-stats">
                    <DiffCounts additions={file.additions} deletions={file.deletions} />
                    <DiffProportionBar additions={file.additions} deletions={file.deletions} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </RevealDisclosure>
      ) : null}
    </div>
  );
}
