import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { DiffStats } from "./DiffStats";
import {
  ArrowBendUpLeft,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  ChatCircle,
  Check,
  Columns,
  Copy,
  DotsThree,
  File,
  List,
} from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import {
  resolveDiffStatusBadge,
  splitDisplayPath,
  type DiffSurfaceFile,
  type DiffSurfaceViewMode,
} from "./diffSurfaceTypes";

export interface DiffFileHeaderProps {
  readonly file: DiffSurfaceFile;
  readonly collapsible?: boolean | undefined;
  readonly collapsed?: boolean | undefined;
  readonly onToggleCollapsed?: (() => void) | undefined;
  readonly viewMode: DiffSurfaceViewMode;
  readonly onViewModeChange: (mode: DiffSurfaceViewMode) => void;
  readonly wrapLines: boolean;
  readonly onWrapLinesChange: (wrap: boolean) => void;
  readonly leadingSlot?: ReactNode | undefined;
  readonly actionsSlot?: ReactNode | undefined;
  readonly fileReferenceMenuLabel?: string | undefined;
  readonly onBringToConversation?: ((filePath: string) => void) | undefined;
  readonly onCopyPath?: ((file: DiffSurfaceFile) => void) | undefined;
  readonly onOpenFile?: ((file: DiffSurfaceFile) => void) | undefined;
}

export function DiffFileHeader({
  file,
  collapsible = false,
  collapsed = false,
  onToggleCollapsed,
  viewMode,
  onViewModeChange,
  wrapLines,
  onWrapLinesChange,
  leadingSlot,
  actionsSlot,
  fileReferenceMenuLabel,
  onBringToConversation,
  onCopyPath,
  onOpenFile,
}: DiffFileHeaderProps) {
  const gt = useGT();
  const statusBadge = resolveDiffStatusBadge(file.status);
  const identityContent = (
    <FileIdentity file={file} collapsible={collapsible} collapsed={collapsed} />
  );
  return (
    <div
      data-slot="diff-file-header"
      data-collapsed={collapsed ? "" : undefined}
      data-status={file.status}
    >
      {leadingSlot ? <div data-slot="diff-file-leading">{leadingSlot}</div> : null}

      {collapsible && onToggleCollapsed ? (
        <button
          type="button"
          data-slot="diff-file-toggle"
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? gt("Expand diff for {path}", { path: file.path })
              : gt("Collapse diff for {path}", { path: file.path })
          }
          onClick={onToggleCollapsed}
        >
          {identityContent}
        </button>
      ) : (
        <div data-slot="diff-file-identity">{identityContent}</div>
      )}

      <div data-slot="diff-file-meta">
        <DiffStats additions={file.additions} deletions={file.deletions} />
        {statusBadge ? (
          <span
            data-slot="diff-status-badge"
            data-status={file.status}
            aria-label={resolveStatusLabel(file.status, gt)}
          >
            {statusBadge}
          </span>
        ) : null}

        {actionsSlot ? <div data-slot="diff-file-actions">{actionsSlot}</div> : null}
        {onBringToConversation && !fileReferenceMenuLabel && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="micro"
                  variant="ghost"
                  aria-label={gt("Reference in chat")}
                  onClick={() => onBringToConversation(file.path)}
                />
              }
            >
              <ChatCircle size={13} aria-hidden />
              <span data-slot="diff-reference-label">
                <T>Reference in chat</T>
              </span>
            </TooltipTrigger>
            <TooltipPopup variant="glass">
              <T>Reference in chat</T>
            </TooltipPopup>
          </Tooltip>
        )}

        <DiffOptions
          file={file}
          viewMode={viewMode}
          wrapLines={wrapLines}
          onViewModeChange={onViewModeChange}
          onWrapLinesChange={onWrapLinesChange}
          onCopyPath={onCopyPath}
          onOpenFile={onOpenFile}
          fileReferenceMenuLabel={fileReferenceMenuLabel}
          onBringToConversation={onBringToConversation}
        />
      </div>
    </div>
  );
}

function resolveStatusLabel(
  status: DiffSurfaceFile["status"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "added":
      return gt("Added file");
    case "deleted":
      return gt("Deleted file");
    case "renamed":
      return gt("Renamed file");
    case "untracked":
      return gt("Untracked file");
    case "modified":
      return gt("Modified file");
  }
}

function DiffOptions({
  file,
  viewMode,
  onViewModeChange,
  wrapLines,
  onWrapLinesChange,
  onCopyPath,
  onOpenFile,
  fileReferenceMenuLabel,
  onBringToConversation,
}: DiffFileHeaderProps) {
  const gt = useGT();
  const { filename } = splitDisplayPath(file.path);
  const handleCopyPath = () => {
    if (onCopyPath) onCopyPath(file);
    else void navigator.clipboard?.writeText(file.path).catch(() => {});
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-slot="diff-file-menu-trigger"
            aria-label={gt("Diff options for {filename}", { filename })}
          />
        }
      >
        <DotsThree size={14} weight="regular" aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={4}>
        <MenuItem onClick={() => onViewModeChange("unified")}>
          <List size={14} aria-hidden="true" />
          <span className="flex-1">
            <T>Unified diff</T>
          </span>
          {viewMode === "unified" ? <Check size={13} aria-hidden="true" /> : null}
        </MenuItem>
        <MenuItem onClick={() => onViewModeChange("split")}>
          <Columns size={14} aria-hidden="true" />
          <span className="flex-1">
            <T>Split diff</T>
          </span>
          {viewMode === "split" ? <Check size={13} aria-hidden="true" /> : null}
        </MenuItem>
        <MenuItem onClick={() => onWrapLinesChange(!wrapLines)}>
          <ArrowBendUpLeft size={14} aria-hidden="true" />
          <span className="flex-1">
            <T>Wrap lines</T>
          </span>
          {wrapLines ? <Check size={13} aria-hidden="true" /> : null}
        </MenuItem>
        <MenuSeparator />
        {fileReferenceMenuLabel && onBringToConversation ? (
          <MenuItem onClick={() => onBringToConversation(file.path)}>
            <ChatCircle size={14} aria-hidden="true" />
            {fileReferenceMenuLabel}
          </MenuItem>
        ) : null}
        <MenuItem onClick={handleCopyPath}>
          <Copy size={14} aria-hidden="true" />
          <T>Copy path</T>
        </MenuItem>
        {onOpenFile ? (
          <MenuItem onClick={() => onOpenFile(file)}>
            <ArrowSquareOut size={14} aria-hidden="true" />
            <T>Open file</T>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function FileIdentity({
  file,
  collapsible,
  collapsed,
}: Pick<DiffFileHeaderProps, "file" | "collapsible" | "collapsed">) {
  const { filename, directory } = splitDisplayPath(file.path);
  const renameSource =
    file.status === "renamed" && file.oldPath && file.oldPath !== file.path
      ? splitDisplayPath(file.oldPath).filename
      : null;

  return (
    <>
      {collapsible ? (
        <span data-slot="diff-file-chevron" aria-hidden="true">
          {collapsed ? <CaretRight size={12} /> : <CaretDown size={12} />}
        </span>
      ) : null}
      <File size={13} weight="regular" aria-hidden="true" data-slot="diff-file-icon" />
      <span data-slot="diff-file-name">{filename}</span>
      {renameSource ? (
        <span data-slot="diff-file-rename-from">
          <T>from</T> {renameSource}
        </span>
      ) : null}
      {directory ? (
        <span data-slot="diff-file-dir" dir="rtl">
          <bdi>{directory}</bdi>
        </span>
      ) : null}
    </>
  );
}
