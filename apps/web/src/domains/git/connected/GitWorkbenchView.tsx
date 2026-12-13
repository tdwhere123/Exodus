import { Activity, useState, type FormEvent, type ReactNode } from "react";
import { T, useGT, Var } from "gt-react";

import type { ViewProps } from "~/space/viewRegistry";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";

import { GitRepositoryActions } from "./GitRepositoryActions";
import { GitWorkbench } from "../workbench/GitWorkbench";
import type { GitChangeFile, GitWorkbenchProps } from "../workbench/gitWorkbenchTypes";
import { useGitWorkbench } from "./useGitWorkbench";
import { useGitWorkspace, type UseGitWorkbenchOptions } from "./useGitWorkspace";

export type ConnectedGitWorkbenchProps = UseGitWorkbenchOptions;

function WorkbenchEmptyNotice(props: {
  readonly title: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <div
      data-slot="git-workbench-empty"
      className="flex max-w-sm flex-col items-center gap-1.5 px-4 py-6 text-center"
    >
      <p data-slot="git-workbench-empty-title" className="text-sm font-medium text-(--ex-text)">
        {props.title}
      </p>
      <p
        data-slot="git-workbench-empty-description"
        className="text-xs leading-relaxed text-(--ex-text-muted)"
      >
        {props.description}
      </p>
    </div>
  );
}

function buildEmptyState(
  scopeStatus: ReturnType<typeof useGitWorkbench>["projectScope"]["status"],
  isRepo: boolean | undefined,
  repositoryActions: ReactNode,
): GitWorkbenchProps["emptyState"] {
  if (scopeStatus === "missing_project") {
    return (
      <WorkbenchEmptyNotice
        title={<T>Project workspace unavailable</T>}
        description={
          <T>Select an active project workspace to view changes, branches, and commit history.</T>
        }
      />
    );
  }
  if (scopeStatus === "scratch_project") {
    return (
      <WorkbenchEmptyNotice
        title={<T>Project repository required</T>}
        description={
          <T>
            Scratch sessions do not have a Git workspace. Open a project folder to inspect source
            control.
          </T>
        }
      />
    );
  }
  if (scopeStatus === "ready" && isRepo === false) {
    return (
      <>
        <WorkbenchEmptyNotice
          title={<T>Not a Git repository</T>}
          description={<T>This project folder is not initialized as a Git repository yet.</T>}
        />
        {repositoryActions}
      </>
    );
  }
  return undefined;
}

function CreateBranchDialog({
  commitHash,
  shortHash,
  creating,
  error,
  onClose,
  onSubmit,
}: {
  readonly commitHash: string | null;
  readonly shortHash: string | null;
  readonly creating: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (branchName: string) => void;
}) {
  const gt = useGT();
  const [branchName, setBranchName] = useState(() => (shortHash ? `branch-${shortHash}` : ""));

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(branchName);
  };

  return (
    <Dialog
      open={commitHash !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Create branch</T>
          </DialogTitle>
          <DialogDescription>
            {shortHash ? (
              <T>
                Create and switch to a new branch at commit <Var>{shortHash}</Var>.
              </T>
            ) : (
              <T>Create a new branch.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <DialogPanel>
            <Input
              value={branchName}
              onChange={(event) => setBranchName(event.target.value)}
              placeholder={gt("feature/branch-name")}
              aria-label={gt("Branch name")}
              disabled={creating}
            />
            {error ? (
              <p role="alert" className="text-xs text-(--ex-error)">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="ghost" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button type="submit" size="sm" disabled={creating || branchName.trim().length === 0}>
              <T>Create branch</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function DiscardFileDialog({
  file,
  discarding,
  onClose,
  onConfirm,
}: {
  readonly file: GitChangeFile | null;
  readonly discarding: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const isUntracked = file?.status === "untracked";
  return (
    <Dialog
      open={file !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {isUntracked ? <T>Delete untracked file?</T> : <T>Discard unstaged changes?</T>}
          </DialogTitle>
          <DialogDescription>
            {file ? (
              isUntracked ? (
                <T>
                  This will permanently delete untracked file <Var>{file.path}</Var> from the
                  working tree. This cannot be undone.
                </T>
              ) : (
                <T>
                  Unstaged edits in <Var>{file.path}</Var> will be permanently discarded.
                </T>
              )
            ) : null}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose
            render={<Button type="button" size="sm" variant="ghost" disabled={discarding} />}
          >
            <T>Cancel</T>
          </DialogClose>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={discarding}
            onClick={onConfirm}
          >
            {isUntracked ? <T>Delete file</T> : <T>Discard changes</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ConnectedGitWorkbench(props: ConnectedGitWorkbenchProps) {
  const workspace = useGitWorkspace(props);
  return <GitCopyWorkbench key={workspace.copyKey} options={props} workspace={workspace} />;
}

function GitCopyWorkbench({
  options,
  workspace,
}: {
  readonly options: ConnectedGitWorkbenchProps;
  readonly workspace: ReturnType<typeof useGitWorkspace>;
}) {
  const { theme, attachTheme } = useSurfaceTheme();
  const { projectScope, isRepo, workbenchProps, branchDialog, discardDialog } = useGitWorkbench(
    options,
    workspace,
  );
  const repositoryActions =
    projectScope.status === "ready" && workspace.activeCwd !== null ? (
      <GitRepositoryActions
        environmentId={projectScope.environmentId}
        cwd={workspace.activeCwd}
        isRepo={isRepo === true}
      />
    ) : null;

  return (
    <div ref={attachTheme} className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      <GitWorkbench
        {...workbenchProps}
        appearance={theme.appearance}
        headerExtra={isRepo === true ? repositoryActions : null}
        emptyState={buildEmptyState(
          projectScope.status,
          isRepo,
          isRepo === false ? repositoryActions : null,
        )}
      />
      <CreateBranchDialog
        key={branchDialog.commit?.hash ?? "closed"}
        commitHash={branchDialog.commit?.hash ?? null}
        shortHash={branchDialog.commit?.shortHash ?? null}
        creating={branchDialog.creating}
        error={branchDialog.error}
        onClose={branchDialog.close}
        onSubmit={branchDialog.submit}
      />
      <DiscardFileDialog
        file={discardDialog.file}
        discarding={discardDialog.discarding}
        onClose={discardDialog.close}
        onConfirm={discardDialog.confirm}
      />
    </div>
  );
}

/** Mounted resource view for `ResourceRef` kind `"git"`. Default export only. */
export default function GitWorkbenchView(props: ViewProps<"git">) {
  return (
    <Activity mode={props.visible ? "visible" : "hidden"}>
      <ConnectedGitWorkbench {...props} />
    </Activity>
  );
}
