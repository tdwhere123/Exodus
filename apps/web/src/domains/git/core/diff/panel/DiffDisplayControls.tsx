import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { CaretUpDown as ChevronsUpDownIcon } from "~/ui/icons";
import {
  Columns as Columns2Icon,
  Flask as FlaskConicalOffIcon,
  TreeStructure as FolderTreeIcon,
  Paragraph as PilcrowIcon,
  Rows as Rows3Icon,
  TextIndent as TextWrapIcon,
  ArrowsInLineVertical as ChevronsDownUpIcon,
} from "@phosphor-icons/react";
import { cn } from "~/ui/cn";
import { DiffStatLabel } from "~/domains/git/core/diff/DiffStatLabel";
import { Button } from "~/ui/primitives/button";
import { ToggleGroup, Toggle } from "~/ui/primitives/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { useDiffPanelModel } from "../../useDiffPanelModel";

export function DiffDisplayControls({
  allDiffFilesCollapsed,
  canRefreshGitDiff,
  codeViewFiles,
  diffFileKeys,
  diffIgnoreWhitespace,
  diffLayout,
  diffLineStat,
  fileTreeOpen,
  gt,
  headerCommitSha,
  hideTestFiles,
  isGitSelection,
  isRefreshingDiff,
  narrowHeaderHidden,
  onDiffLayout,
  onIgnoreWhitespace,
  refreshDiffFromUserAction,
  selectedGitSource,
  setFileTreeOpen,
  setHideTestFiles,
  setWordWrapOverride,
  testFileCount,
  toggleDiffFileCollapse,
  wordWrap,
}: ReturnType<typeof useDiffPanelModel>["displayControls"]) {
  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]",
        headerCommitSha !== null && "gap-0",
      )}
    >
      {codeViewFiles.length > 0 || (isGitSelection && selectedGitSource?.files?.length) ? (
        <span className={cn("contents", narrowHeaderHidden)}>
          <DiffStatLabel
            additions={diffLineStat.additions}
            deletions={diffLineStat.deletions}
            className="mr-1 text-2xs"
            layout="inline"
          />
        </span>
      ) : null}
      {canRefreshGitDiff && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={isRefreshingDiff ? gt("Refreshing diff") : gt("Refresh diff")}
                onClick={refreshDiffFromUserAction}
              />
            }
          >
            <RefreshIcon size="sm" refreshing={isRefreshingDiff} />
          </TooltipTrigger>
          <TooltipPopup side="top">
            {isRefreshingDiff ? gt("Refreshing diff…") : gt("Refresh diff")}
          </TooltipPopup>
        </Tooltip>
      )}
      {diffFileKeys.length > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={
                  allDiffFilesCollapsed ? gt("Expand all files") : gt("Collapse all files")
                }
                onClick={toggleDiffFileCollapse}
              />
            }
          >
            {allDiffFilesCollapsed ? (
              <ChevronsUpDownIcon className="size-3.5" />
            ) : (
              <ChevronsDownUpIcon className="size-3.5" />
            )}
          </TooltipTrigger>
          <TooltipPopup side="top">
            {allDiffFilesCollapsed ? gt("Expand all files") : gt("Collapse all files")}
          </TooltipPopup>
        </Tooltip>
      )}
      <span className={cn("contents", narrowHeaderHidden)}>
        <ToggleGroup
          aria-label={gt("Diff layout")}
          className="shrink-0"
          variant="segmented"
          value={[diffLayout]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "stacked" || next === "split") {
              onDiffLayout(next);
            }
          }}
        >
          <Toggle aria-label={gt("Stacked diff view")} value="stacked">
            <Rows3Icon className="size-3.5" />
          </Toggle>
          <Toggle aria-label={gt("Split diff view")} value="split">
            <Columns2Icon className="size-3.5" />
          </Toggle>
        </ToggleGroup>
      </span>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle
              aria-label={
                wordWrap ? gt("Disable diff line wrapping") : gt("Enable diff line wrapping")
              }
              variant="ghost"
              size="sm"
              pressed={wordWrap}
              onPressedChange={(pressed) => {
                setWordWrapOverride(Boolean(pressed));
              }}
            />
          }
        >
          <TextWrapIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="top">
          {wordWrap ? gt("Disable line wrapping") : gt("Enable line wrapping")}
        </TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Toggle
              aria-label={
                diffIgnoreWhitespace ? gt("Show whitespace changes") : gt("Hide whitespace changes")
              }
              variant="ghost"
              size="sm"
              pressed={diffIgnoreWhitespace}
              onPressedChange={(pressed) => {
                onIgnoreWhitespace(Boolean(pressed));
              }}
            />
          }
        >
          <PilcrowIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup side="top">
          {diffIgnoreWhitespace ? gt("Show whitespace changes") : gt("Hide whitespace changes")}
        </TooltipPopup>
      </Tooltip>
      {testFileCount > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                aria-label={gt("Hide test files")}
                variant="ghost"
                size="sm"
                pressed={hideTestFiles}
                onPressedChange={(pressed) => setHideTestFiles(Boolean(pressed))}
              />
            }
          >
            <FlaskConicalOffIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="top">
            {hideTestFiles
              ? gt(
                  "{count, plural, one {Show {count} hidden test file} other {Show {count} hidden test files}}",
                  { count: testFileCount },
                )
              : gt("Hide test files")}
          </TooltipPopup>
        </Tooltip>
      )}
      {diffFileKeys.length > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Toggle
                aria-label={fileTreeOpen ? gt("Hide file tree") : gt("Show file tree")}
                variant="ghost"
                size="sm"
                pressed={fileTreeOpen}
                onPressedChange={(pressed) => setFileTreeOpen(Boolean(pressed))}
              />
            }
          >
            <FolderTreeIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="top">
            {fileTreeOpen ? gt("Hide file tree") : gt("Show file tree")}
          </TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}
