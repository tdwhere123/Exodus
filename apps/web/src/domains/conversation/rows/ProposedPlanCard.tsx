import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@exodus/shared/proposedPlanText";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { memo, use, useId, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import {
  buildCollapsedProposedPlanPreviewMarkdown,
  buildProposedPlanMarkdownFilename,
  downloadPlanAsTextFile,
  normalizePlanMarkdownForExport,
} from "~/domains/conversation/rows/proposedPlan";
import { cn } from "~/ui/cn";
import { DotsThree } from "~/ui/icons";
import { stackedThreadToast, toastManager, type ToastNotice } from "~/ui/layout/toast";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

import ChatMarkdown from "../markdown/blocks/ChatMarkdown";
import { findRevealRef } from "../markdown/pipeline/markdownFindContext";
import { WorkRowsHostContext } from "./workRowContext";

export type ProposedPlanSaveOutcome =
  | { readonly status: "saved"; readonly relativePath: string }
  | { readonly status: "interrupted" }
  | { readonly status: "error"; readonly message?: string | undefined };

export interface ProposedPlanCardProps {
  readonly planMarkdown: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly findActive?: boolean | undefined;
  readonly canWriteFiles?: boolean | undefined;
  readonly onNotify?: ((notice: ToastNotice) => void) | undefined;
  readonly onSaveToWorkspace?:
    | ((input: {
        readonly cwd: string;
        readonly relativePath: string;
        readonly contents: string;
      }) => Promise<ProposedPlanSaveOutcome>)
    | undefined;
}

export const ProposedPlanCard = memo(function ProposedPlanCard(props: ProposedPlanCardProps) {
  const host = use(WorkRowsHostContext);
  if (
    props.canWriteFiles === undefined &&
    props.onSaveToWorkspace === undefined &&
    host?.renderConnectedPlanCard
  ) {
    return host.renderConnectedPlanCard({
      planMarkdown: props.planMarkdown,
      environmentId: props.environmentId,
      threadRef: props.threadRef,
      cwd: props.cwd,
      workspaceRoot: props.workspaceRoot,
      findActive: props.findActive,
      onNotify: props.onNotify,
    });
  }
  return <PureProposedPlanCard {...props} />;
});

function PureProposedPlanCard({
  planMarkdown,
  environmentId,
  threadRef,
  cwd,
  workspaceRoot,
  findActive = false,
  canWriteFiles = false,
  onSaveToWorkspace,
  onNotify,
}: ProposedPlanCardProps) {
  const gt = useGT();
  const messages = useMessages();
  const notify =
    onNotify ??
    ((notice: ToastNotice) => {
      toastManager.add(notice.type === "error" ? stackedThreadToast(notice) : notice);
    });
  const [expanded, setExpanded] = useState(false);
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [lastSavePath, setLastSavePath] = useState("");
  const [isSavingToWorkspace, setIsSavingToWorkspace] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "plan",
      unavailableMessage: msg("Clipboard API is unavailable while copying plan."),
      failureMessage: msg("Failed to copy plan to the clipboard."),
    },
    onError: (error) => {
      notify({
        type: "error",
        title: gt("Could not copy plan"),
        description:
          error instanceof Error ? error.message : gt("An error occurred while copying."),
      });
    },
  });
  const title = proposedPlanTitle(planMarkdown) ?? gt("Proposed plan");
  const lineCount = planMarkdown.split("\n").length;
  const canCollapse = planMarkdown.length > 900 || lineCount > 20;
  const displayedPlanMarkdown = stripDisplayedPlanMarkdown(planMarkdown);
  const collapsedPreview = canCollapse
    ? buildCollapsedProposedPlanPreviewMarkdown(planMarkdown, { maxLines: 10 }, messages)
    : null;
  const isCollapsed = canCollapse && !expanded;
  // Mount clipped plans during find to count hidden matches without revealing them.
  const showPreview = isCollapsed && !findActive;
  const revealRef = findRevealRef(() => setExpanded(true));
  const downloadFilename = buildProposedPlanMarkdownFilename(planMarkdown);
  const saveContents = normalizePlanMarkdownForExport(planMarkdown);
  const canSaveToWorkspace = canWriteFiles && Boolean(workspaceRoot) && Boolean(onSaveToWorkspace);

  const handleDownload = () => {
    downloadPlanAsTextFile(downloadFilename, saveContents);
  };

  const handleCopyPlan = () => {
    copyToClipboard(saveContents);
  };

  const openSaveDialog = () => {
    if (!canWriteFiles || !onSaveToWorkspace) return;
    if (!workspaceRoot) {
      notify({
        type: "error",
        title: gt("Workspace path is unavailable"),
        description: gt("This thread does not have a workspace path to save into."),
      });
      return;
    }
    setIsSaveDialogOpen(true);
  };

  const handleSaveToWorkspace = (savePath: string) => {
    const relativePath = savePath.trim();
    if (!workspaceRoot || !canWriteFiles || !onSaveToWorkspace) return;
    if (!relativePath) {
      notify({
        type: "warning",
        title: gt("Enter a workspace path"),
      });
      return;
    }

    setLastSavePath(savePath);
    setIsSavingToWorkspace(true);
    void onSaveToWorkspace({
      cwd: workspaceRoot,
      relativePath,
      contents: saveContents,
    }).then((outcome) => {
      setIsSavingToWorkspace(false);
      if (outcome.status === "saved") {
        setIsSaveDialogOpen(false);
        notify({
          type: "success",
          title: gt("Plan saved to workspace"),
          description: outcome.relativePath,
        });
        return;
      }
      if (outcome.status === "error") {
        notify({
          type: "error",
          title: gt("Could not save plan"),
          description: outcome.message ?? gt("An error occurred while saving."),
        });
      }
    });
  };

  return (
    <div className="rounded-(--ex-radius-floating) border border-(--ex-border) bg-(--ex-surface) p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="secondary">{gt("Plan", { $context: "badge, noun" })}</Badge>
          <h3
            data-thread-find-text="true"
            className="truncate text-sm font-medium text-(color:--ex-text)"
          >
            {title}
          </h3>
        </div>
        <Menu>
          <MenuTrigger
            render={<Button aria-label={gt("Plan actions")} size="icon-xs" variant="outline" />}
          >
            <DotsThree aria-hidden className="size-4" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={handleCopyPlan}>
              {isCopied ? gt("Copied!") : gt("Copy to clipboard")}
            </MenuItem>
            <MenuItem onClick={handleDownload}>
              <T>Download as markdown</T>
            </MenuItem>
            <MenuItem
              onClick={openSaveDialog}
              disabled={!canSaveToWorkspace || isSavingToWorkspace}
            >
              <T>Save to workspace</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      <div className="mt-4">
        <div
          ref={revealRef}
          className={cn("relative", isCollapsed && "max-h-104 overflow-hidden")}
          data-thread-find-text="true"
          data-thread-find-fold={isCollapsed ? "" : undefined}
        >
          {showPreview ? (
            <ChatMarkdown
              text={collapsedPreview ?? ""}
              cwd={cwd}
              environmentId={environmentId}
              threadRef={threadRef}
              isStreaming={false}
              headingLevelOffset={3}
            />
          ) : (
            <ChatMarkdown
              text={displayedPlanMarkdown}
              cwd={cwd}
              environmentId={environmentId}
              threadRef={threadRef}
              isStreaming={false}
              headingLevelOffset={3}
            />
          )}
          {isCollapsed ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-linear-to-t from-(--ex-surface) via-(--ex-surface)/80 to-transparent" />
          ) : null}
        </div>
        {canCollapse ? (
          <div className="mt-4 flex justify-center">
            <Button
              size="sm"
              variant="outline"
              data-scroll-anchor-ignore
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? gt("Collapse plan") : gt("Expand plan")}
            </Button>
          </div>
        ) : null}
      </div>

      <Dialog
        open={isSaveDialogOpen}
        onOpenChange={(open) => {
          if (!isSavingToWorkspace) {
            setIsSaveDialogOpen(open);
          }
        }}
      >
        <DialogPopup className="max-w-xl">
          <SavePlanToWorkspaceForm
            initialPath={lastSavePath || downloadFilename}
            placeholder={downloadFilename}
            workspaceRoot={workspaceRoot}
            canWriteFiles={canSaveToWorkspace}
            saving={isSavingToWorkspace}
            onCancel={() => setIsSaveDialogOpen(false)}
            onSave={handleSaveToWorkspace}
          />
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function SavePlanToWorkspaceForm({
  initialPath,
  placeholder,
  workspaceRoot,
  canWriteFiles,
  saving,
  onCancel,
  onSave,
}: {
  initialPath: string;
  placeholder: string;
  workspaceRoot: string | undefined;
  canWriteFiles: boolean;
  saving: boolean;
  onCancel: () => void;
  onSave: (path: string) => void;
}) {
  const gt = useGT();
  const [savePath, setSavePath] = useState(initialPath);
  const savePathInputId = useId();
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Save plan to workspace</T>
        </DialogTitle>
        <DialogDescription>
          {workspaceRoot !== undefined ? (
            <T>
              Enter a path relative to{" "}
              <code>
                <Var>{workspaceRoot}</Var>
              </code>
              .
            </T>
          ) : (
            <T>
              Enter a path relative to <code>the workspace</code>.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <label htmlFor={savePathInputId} className="grid gap-1.5">
          <span className="text-xs font-medium text-(color:--ex-text)">
            <T>Workspace path</T>
          </span>
          <Input
            id={savePathInputId}
            value={savePath}
            onChange={(event) => setSavePath(event.target.value)}
            placeholder={placeholder}
            spellCheck={false}
            disabled={saving}
          />
        </label>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" size="sm" onClick={onCancel} disabled={saving}>
          <T>Cancel</T>
        </Button>
        <Button size="sm" onClick={() => onSave(savePath)} disabled={!canWriteFiles || saving}>
          {saving ? gt("Saving...") : gt("Save")}
        </Button>
      </DialogFooter>
    </>
  );
}
