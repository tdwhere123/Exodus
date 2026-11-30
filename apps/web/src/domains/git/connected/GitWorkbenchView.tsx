import { useState, type FormEvent, type ReactNode } from "react";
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

import { GitWorkbench } from "../workbench/GitWorkbench";
import type { GitWorkbenchProps } from "../workbench/gitWorkbenchTypes";
import { useGitWorkbench, type UseGitWorkbenchOptions } from "./useGitWorkbench";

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
      <WorkbenchEmptyNotice
        title={<T>Not a Git repository</T>}
        description={<T>This project folder is not initialized as a Git repository yet.</T>}
      />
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
  const [branchName, setBranchName] = useState("");
  const defaultSuggestion = shortHash ? `branch-${shortHash}` : "";
  const effectiveValue = branchName || defaultSuggestion;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(effectiveValue);
  };

  return (
    <Dialog
      open={commitHash !== null}
      onOpenChange={(open) => {
        if (!open) {
          setBranchName("");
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
              value={effectiveValue}
              onChange={(event) => setBranchName(event.target.value)}
              placeholder={gt("feature/branch-name")}
              aria-label={gt("Branch name")}
              disabled={creating}
            />
            {error ? (
              <p role="alert" className="text-xs text-(--ex-danger)">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" size="sm" variant="ghost" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button
              type="submit"
              size="sm"
              disabled={creating || effectiveValue.trim().length === 0}
            >
              <T>Create branch</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function ConnectedGitWorkbench(props: ConnectedGitWorkbenchProps) {
  const { theme, attachTheme } = useSurfaceTheme();
  const { projectScope, isRepo, workbenchProps, branchDialog } = useGitWorkbench(props);

  return (
    <div ref={attachTheme} className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      <GitWorkbench
        {...workbenchProps}
        appearance={theme.appearance}
        emptyState={buildEmptyState(projectScope.status, isRepo)}
      />
      <CreateBranchDialog
        commitHash={branchDialog.commit?.hash ?? null}
        shortHash={branchDialog.commit?.shortHash ?? null}
        creating={branchDialog.creating}
        error={branchDialog.error}
        onClose={branchDialog.close}
        onSubmit={branchDialog.submit}
      />
    </div>
  );
}

/** Mounted resource view for `ResourceRef` kind `"git"`. Default export only. */
export default function GitWorkbenchView(props: ViewProps<"git">) {
  return <ConnectedGitWorkbench {...props} />;
}
