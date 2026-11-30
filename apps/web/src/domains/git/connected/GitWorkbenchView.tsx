import type { ReactNode } from "react";
import { T } from "gt-react";

import type { ViewProps } from "~/space/viewRegistry";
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

export function ConnectedGitWorkbench(props: ConnectedGitWorkbenchProps) {
  const { theme, attachTheme } = useSurfaceTheme();
  const { projectScope, isRepo, workbenchProps } = useGitWorkbench(props);

  return (
    <div ref={attachTheme} className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      <GitWorkbench
        {...workbenchProps}
        appearance={theme.appearance}
        emptyState={buildEmptyState(projectScope.status, isRepo)}
      />
    </div>
  );
}

/** Mounted resource view for `ResourceRef` kind `"git"`. Default export only. */
export default function GitWorkbenchView(props: ViewProps<"git">) {
  return <ConnectedGitWorkbench {...props} />;
}
