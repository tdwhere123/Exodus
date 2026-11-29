import { T, useGT } from "gt-react";

import { CaretDown, GitDiff } from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";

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

export function TurnChangeCapsule({
  fileCount,
  additions,
  deletions,
  workspaceCopyLabel,
  onOpenDiff,
  files,
}: TurnChangeCapsuleProps) {
  const gt = useGT();
  if (fileCount === 0) return null;
  const countLabel = fileCount === 1 ? gt("1 file") : gt("{count} files", { count: fileCount });
  return (
    <Collapsible>
      <div data-slot="turn-change">
        <GitDiff size={14} aria-hidden="true" />
        {files?.length ? (
          <CollapsibleTrigger data-slot="turn-change-action">
            {countLabel}
            <CaretDown size={10} aria-hidden="true" />
          </CollapsibleTrigger>
        ) : (
          <span>{countLabel}</span>
        )}
        <DiffCounts additions={additions} deletions={deletions} />
        {workspaceCopyLabel && <span data-slot="turn-change-copy">{workspaceCopyLabel}</span>}
        <button
          type="button"
          data-slot="turn-change-action"
          data-action="view-diff"
          onClick={() => onOpenDiff()}
        >
          <T>View diff</T>
        </button>
      </div>
      {files?.length ? (
        <CollapsiblePanel animate={false}>
          <ul data-slot="turn-change-files" role="list" aria-label={gt("Changed files")}>
            {files.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  data-slot="turn-change-file"
                  onClick={() => onOpenDiff(file.path)}
                >
                  <span>{file.path}</span>
                  <DiffCounts additions={file.additions} deletions={file.deletions} />
                </button>
              </li>
            ))}
          </ul>
        </CollapsiblePanel>
      ) : null}
    </Collapsible>
  );
}
