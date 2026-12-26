import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { DiffStats } from "../diff-surface/DiffStats";
import { navigateListRows } from "../workbench/listNavigation";
import { resolveDiffStatusBadge, splitDisplayPath } from "../diff-surface/diffSurfaceTypes";
import {
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
  Check,
  File,
  Minus,
  Plus,
  WarningCircle,
} from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { GitChangeFile, GitChangeSection } from "../workbench/gitWorkbenchTypes";

export interface ChangesFileListProps {
  readonly conflicts: ReadonlyArray<GitChangeFile>;
  readonly staged: ReadonlyArray<GitChangeFile>;
  readonly unstaged: ReadonlyArray<GitChangeFile>;
  readonly selectedFileId: string | null;
  readonly onSelectFile: (file: GitChangeFile) => void;
  readonly onStageFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onUnstageFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onDiscardFile?: ((file: GitChangeFile) => void) | undefined;
  readonly onStageAll?: (() => void) | undefined;
  readonly onUnstageAll?: (() => void) | undefined;
}

interface ChangeSectionBlockProps {
  readonly section: GitChangeSection;
  readonly title: ReactNode;
  readonly files: ReadonlyArray<GitChangeFile>;
  readonly selectedFileId: string | null;
  readonly onSelectFile: (file: GitChangeFile) => void;
  readonly headerAction?: ReactNode | undefined;
  readonly renderRowActions: (file: GitChangeFile) => ReactNode;
}

function ChangeSectionBlock({
  section,
  title,
  files,
  selectedFileId,
  onSelectFile,
  headerAction,
  renderRowActions,
}: ChangeSectionBlockProps) {
  const [collapsed, setCollapsed] = useState(false);
  if (!files.length) return null;
  return (
    <section data-slot="git-changes-section" data-section={section}>
      <div data-slot="git-changes-section-header">
        <button
          type="button"
          data-slot="git-changes-section-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          <span data-slot="git-changes-chevron" aria-hidden="true">
            {collapsed ? <CaretRight size={11} /> : <CaretDown size={11} />}
          </span>
          {section === "conflicts" ? (
            <WarningCircle size={12} aria-hidden="true" data-slot="git-changes-conflict-icon" />
          ) : null}
          <span data-slot="git-changes-section-title">{title}</span>
          <span data-slot="git-changes-section-count">{files.length}</span>
        </button>
        {headerAction ? <div data-slot="git-changes-section-action">{headerAction}</div> : null}
      </div>

      {collapsed ? null : (
        <div role="list" data-slot="git-changes-list">
          {files.map((file) => (
            <ChangeRow
              key={file.id}
              file={file}
              selectedFileId={selectedFileId}
              onSelectFile={onSelectFile}
              actions={renderRowActions(file)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ChangeRow({
  file,
  selectedFileId,
  onSelectFile,
  actions,
}: Pick<ChangeSectionBlockProps, "selectedFileId" | "onSelectFile"> & {
  file: GitChangeFile;
  actions: ReactNode;
}) {
  const selected = file.id === selectedFileId;
  const { filename, directory } = splitDisplayPath(file.path);
  const badge = resolveDiffStatusBadge(file.status, { includeUntracked: true });
  return (
    <div role="listitem" data-slot="git-change-row" data-selected={selected ? "" : undefined}>
      <button
        type="button"
        data-slot="git-change-row-select"
        data-list-row=""
        data-row-id={file.id}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelectFile(file)}
      >
        <File size={13} weight="regular" aria-hidden="true" data-slot="git-change-icon" />
        <span data-slot="git-change-name">{filename}</span>
        {directory ? (
          <span data-slot="git-change-dir" dir="rtl">
            <bdi>{directory}</bdi>
          </span>
        ) : null}
      </button>

      <span data-slot="git-change-meta">
        <DiffStats additions={file.additions} deletions={file.deletions} />
        {badge ? (
          <span data-slot="diff-status-badge" data-status={file.status}>
            {badge}
          </span>
        ) : null}
      </span>

      {actions ? <div data-slot="git-change-actions">{actions}</div> : null}
    </div>
  );
}

interface RowIconActionProps {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
}

function RowIconAction({ label, icon, onClick }: RowIconActionProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-slot="git-change-action-btn"
            aria-label={label}
            onClick={(event) => {
              event.stopPropagation();
              onClick();
            }}
          />
        }
      >
        {icon}
      </TooltipTrigger>
      <TooltipPopup side="top" sideOffset={4}>
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

export function ChangesFileList(props: ChangesFileListProps) {
  const { conflicts, staged, unstaged, selectedFileId, onSelectFile } = props;
  const gt = useGT();
  if (conflicts.length === 0 && staged.length === 0 && unstaged.length === 0) {
    return (
      <div data-slot="git-changes-clean">
        <Check size={16} weight="light" aria-hidden="true" />
        <span>
          <T>Working tree clean</T>
        </span>
      </div>
    );
  }

  const sections = changeSections(props, gt);
  return (
    <div data-slot="git-changes-sections" onKeyDown={navigateListRows}>
      {sections.map((entry) => {
        const { section, files, title, icon: ActionIcon, label, action } = entry;
        return (
          <ChangeSectionBlock
            key={section}
            section={section}
            files={files}
            title={title}
            selectedFileId={selectedFileId}
            onSelectFile={onSelectFile}
            headerAction={
              "all" in entry &&
              entry.all && (
                <RowIconAction
                  label={entry.allLabel}
                  icon={<ActionIcon size={12} aria-hidden="true" />}
                  onClick={entry.all}
                />
              )
            }
            renderRowActions={(file) => {
              const discard = "discard" in entry && entry.discard;
              if (!discard && !action) return null;
              const discardLabel =
                "discardLabel" in entry ? entry.discardLabel(file) : gt("Discard changes");
              return (
                <>
                  {discard && (
                    <RowIconAction
                      label={discardLabel}
                      icon={<ArrowCounterClockwise size={12} aria-hidden="true" />}
                      onClick={() => discard(file)}
                    />
                  )}
                  {action && (
                    <RowIconAction
                      label={label}
                      icon={<ActionIcon size={12} aria-hidden="true" />}
                      onClick={() => action(file)}
                    />
                  )}
                </>
              );
            }}
          />
        );
      })}
    </div>
  );
}

function changeSections(props: ChangesFileListProps, gt: ReturnType<typeof useGT>) {
  const { conflicts, staged, unstaged } = props;
  return [
    {
      section: "conflicts",
      files: conflicts,
      title: <T>Conflicts</T>,
      icon: Plus,
      label: gt("Mark resolved"),
      action: props.onStageFile,
    },
    {
      section: "staged",
      files: staged,
      title: <T>Staged Changes</T>,
      icon: Minus,
      label: gt("Unstage"),
      action: props.onUnstageFile,
      all: props.onUnstageAll,
      allLabel: gt("Unstage all"),
      discard: props.onDiscardFile,
      discardLabel: () => gt("Discard all changes"),
    },
    {
      section: "unstaged",
      files: unstaged,
      title: <T>Changes</T>,
      icon: Plus,
      label: gt("Stage"),
      action: props.onStageFile,
      all: props.onStageAll,
      allLabel: gt("Stage all"),
      discard: props.onDiscardFile,
      discardLabel: (file: GitChangeFile) =>
        file.untracked === true && file.staged !== true
          ? gt("Delete untracked file")
          : gt("Discard unstaged changes"),
    },
  ] as const;
}
