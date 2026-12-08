import { T, useGT } from "gt-react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { CaretDown, FolderSimple } from "~/ui/icons";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import type { GitWorkspaceCopy, GitWorkbenchProps } from "./gitWorkbenchTypes";

function CopyIcon({ copy }: { copy: GitWorkspaceCopy }) {
  return copy.kind === "main" ? (
    <FolderSimple aria-hidden size={14} />
  ) : (
    <WorkerAvatar
      size="xs"
      running={copy.workerRunning ?? false}
      model={copy.workerModel}
      {...(copy.responsibleBotPortraitSrc && {
        responsibleBotPortraitSrc: copy.responsibleBotPortraitSrc,
      })}
      {...(copy.responsibleBotName && { responsibleBotName: copy.responsibleBotName })}
    />
  );
}

export function WorkspaceCopySelector({
  copies,
  activeCopy,
  onSelect,
}: {
  copies: readonly GitWorkspaceCopy[];
  activeCopy: GitWorkspaceCopy | undefined;
  onSelect: GitWorkbenchProps["onSelectWorkspaceCopy"];
}) {
  const gt = useGT();
  const sortedCopies = copies.toSorted(
    (a, b) => Number(b.kind === "main") - Number(a.kind === "main"),
  );
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="xs" data-slot="workspace-copy-selector" />}
      >
        {activeCopy && <CopyIcon copy={activeCopy} />}
        <span className="truncate">
          {activeCopy ? (
            activeCopy.kind === "main" ? (
              gt("Main workspace · {branch}", { branch: activeCopy.branch })
            ) : (
              gt("Isolated copy · {label}", { label: activeCopy.label || activeCopy.branch })
            )
          ) : (
            <T>Select workspace copy</T>
          )}
        </span>
        <CaretDown aria-hidden size={12} />
      </MenuTrigger>
      <MenuPopup
        align="start"
        width="content"
        data-ex-glass="dropdown"
        className="max-w-(--available-width)"
      >
        <MenuRadioGroup
          value={activeCopy?.id ?? null}
          onValueChange={(id: string) => onSelect?.(id)}
        >
          {sortedCopies.map((copy) => (
            <MenuRadioItem key={copy.id} value={copy.id} disabled={!onSelect}>
              <span data-slot="workspace-copy-option">
                <CopyIcon copy={copy} />
                <span className="min-w-0">
                  <span data-slot="workspace-copy-option-title">
                    {copy.kind === "main" ? (
                      <T>Main workspace</T>
                    ) : copy.label ? (
                      gt("Isolated copy · {label}", { label: copy.label })
                    ) : (
                      <T>Isolated copy</T>
                    )}
                  </span>
                  <span data-slot="workspace-copy-path">
                    {gt("Git worktree · {path}", { path: copy.worktreePath })}
                  </span>
                </span>
                <code data-slot="workspace-copy-branch">{copy.branch}</code>
                {copy.changedFilesCount !== null && (
                  <span data-slot="workspace-copy-count">
                    {gt("{count, plural, one {# changed file} other {# changed files}}", {
                      count: copy.changedFilesCount,
                    })}
                  </span>
                )}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function IsolatedCopyContext({
  copy,
  onOpenCopyWorker,
  onMergeWorkspaceCopy,
  onCleanupWorkspaceCopy,
}: {
  copy: GitWorkspaceCopy;
  onOpenCopyWorker: GitWorkbenchProps["onOpenCopyWorker"];
  onMergeWorkspaceCopy: GitWorkbenchProps["onMergeWorkspaceCopy"];
  onCleanupWorkspaceCopy: GitWorkbenchProps["onCleanupWorkspaceCopy"];
}) {
  const gt = useGT();
  const workerId = copy.workerId;
  return (
    <div data-slot="isolated-copy-context">
      <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} data-slot="isolated-copy-attribution" />}>
          <CopyIcon copy={copy} />
          <span className="truncate">
            {copy.label
              ? gt("Isolated copy for {label} · {branch}", {
                  label: copy.label,
                  branch: copy.branch,
                })
              : gt("Isolated copy · {label}", { label: copy.branch })}
          </span>
        </TooltipTrigger>
        <TooltipPopup variant="glass">
          {gt("Git worktree · {path}", { path: copy.worktreePath })}
        </TooltipPopup>
      </Tooltip>
      {workerId && onOpenCopyWorker && (
        <Button size="micro" variant="ghost" onClick={() => onOpenCopyWorker(workerId)}>
          <T>Inspect Worker</T>
        </Button>
      )}
      {onMergeWorkspaceCopy && (
        <Button size="micro" variant="ghost" onClick={() => onMergeWorkspaceCopy(copy.id)}>
          <T>Merge to main</T>
        </Button>
      )}
      {onCleanupWorkspaceCopy && (
        <Button size="micro" variant="ghost" onClick={() => onCleanupWorkspaceCopy(copy.id)}>
          <T>Clean up</T>
        </Button>
      )}
    </div>
  );
}
