import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { CaretDown } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { InlineButton } from "~/ui/primitives/button";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";

import "./handoff.css";

interface FileChange {
  readonly path: string;
  readonly additions: number | null;
  readonly deletions: number | null;
}

interface TurnChangeCapsuleProps {
  readonly fileCount: number;
  readonly additions: number | null;
  readonly deletions: number | null;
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
      {additions !== null && <span data-lines="added">+{additions}</span>}
      {deletions !== null && <span data-lines="removed">−{deletions}</span>}
      {additions === null && deletions === null && <T>Unknown</T>}
    </span>
  );
}

function DiffProportionBar({
  additions,
  deletions,
}: Pick<TurnChangeCapsuleProps, "additions" | "deletions">) {
  if (additions === null || deletions === null || (additions <= 0 && deletions <= 0)) return null;
  return (
    <span data-slot="turn-change-bar" aria-hidden="true">
      {additions > 0 && <span data-bar="added" style={{ flexGrow: additions }} />}
      {deletions > 0 && <span data-bar="removed" style={{ flexGrow: deletions }} />}
    </span>
  );
}

// Keep short reviews in a single scan. Longer lists reserve the eighth row for disclosure.
const FILE_PREVIEW_LIMIT = 8;

function ChangedPath({ path }: { readonly path: string }) {
  const split = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return (
    <span data-slot="turn-change-file-path" dir="ltr">
      <bdi>{path.slice(split + 1)}</bdi>
      {split > 0 && <span data-slot="turn-change-directory">{path.slice(0, split)}</span>}
    </span>
  );
}

export function TurnChangeCapsule({
  fileCount,
  additions,
  deletions,
  workspaceCopyLabel,
  onOpenDiff,
  files = [],
}: TurnChangeCapsuleProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const listId = useId();
  if (fileCount === 0) return null;

  const hasFiles = files.length > 0;
  const previewCount = files.length > FILE_PREVIEW_LIMIT ? FILE_PREVIEW_LIMIT - 1 : files.length;
  const remaining = files.length - previewCount;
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
              <span>{countLabel}</span>
              <CaretDown data-slot="turn-change-caret" size={11} aria-hidden="true" />
            </button>
          ) : (
            <span data-slot="turn-change-label">
              <span>{countLabel}</span>
            </span>
          )}
          <DiffCounts additions={additions} deletions={deletions} />
          {workspaceCopyLabel && (
            <span data-slot="turn-change-copy">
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
            {files.slice(0, showAll ? files.length : previewCount).map((file) => (
              <li key={file.path}>
                <Tooltip>
                  <TooltipTrigger
                    type="button"
                    data-slot="turn-change-file"
                    onClick={() => onOpenDiff(file.path)}
                  >
                    <ChangedPath path={file.path} />
                    <span data-slot="turn-change-file-stats">
                      <DiffCounts additions={file.additions} deletions={file.deletions} />
                      <DiffProportionBar additions={file.additions} deletions={file.deletions} />
                    </span>
                  </TooltipTrigger>
                  <TooltipPopup>
                    <bdi dir="ltr">{file.path}</bdi>
                  </TooltipPopup>
                </Tooltip>
              </li>
            ))}
            {remaining > 0 && (
              <li data-slot="turn-change-more">
                <InlineButton
                  tone="muted"
                  aria-expanded={showAll}
                  onClick={() => setShowAll((all) => !all)}
                >
                  {showAll ? gt("Show less") : gt("Show {remaining} more", { remaining })}
                </InlineButton>
              </li>
            )}
            {files.length < fileCount && (
              <li data-slot="turn-change-more">
                <T>Results are truncated.</T> {files.length} / {fileCount}
              </li>
            )}
          </ul>
        </RevealDisclosure>
      ) : null}
    </div>
  );
}
