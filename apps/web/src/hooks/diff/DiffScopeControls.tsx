import { T, Var } from "gt-react";
import { Check as CheckIcon, CaretDown as ChevronDownIcon } from "~/ui/icons";
import { ArrowRight as ArrowRightIcon } from "@phosphor-icons/react";
import { cn } from "~/ui/cn";
import { formatRelativeTimeLabel, formatShortTimestamp } from "~/timestampFormat";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
} from "~/domains/git/core/actions/BranchCombobox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { projectCommitUrl } from "@exodus/client-runtime/workspace/source-control";
import type { useDiffPanelModel } from "./useDiffPanelModel";

export function DiffScopeControls({
  baseRefChoices,
  baseRefItems,
  baseRefQuery,
  branchCommits,
  branchCommitsQuery,
  canReadFiles,
  canSelectBranchBase,
  commitLinkIdentity,
  comparisonBaseRef,
  comparisonHeadRef,
  fileAccess,
  filteredBaseRefItems,
  gitRepositories,
  gitRepository,
  gt,
  headerCommitSha,
  isGitSelection,
  messages,
  openCommitUrl,
  orderedTurnDiffSummaries,
  repositorySections,
  selectBranchBaseRef,
  selectGitRepository,
  selectRepository,
  selectScopeValue,
  selectedBaseRef,
  selectedCommitSha,
  selectedCommitUrl,
  selectedCommitValue,
  selectedScopeLabel,
  selectedScopeValue,
  selectedSection,
  selectedTurnValue,
  setBaseRefQuery,
  setOpenCommitMenu,
  settings,
  threadFolderIsRepo,
  threadFolderName,
  turnDiffsOnly,
  valueForBaseRefChoice,
  ALL_REPOSITORIES,
  AUTOMATIC_BASE_REF,
  THREAD_FOLDER,
}: ReturnType<typeof useDiffPanelModel>["scopeControls"]) {
  return (
    <div className="@container/diff-refs flex min-w-0 flex-1 items-center gap-3 [-webkit-app-region:no-drag]">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="xs" variant="secondary" />}
          className={cn(
            "max-w-full",
            headerCommitSha !== null && "min-w-0 shrink",
            repositorySections.length > 0 && "min-w-14 shrink",
          )}
          aria-label={gt("Diff scope: {scope}", { scope: selectedScopeLabel })}
          data-workspace-focus-default
        >
          <span className="truncate">{selectedScopeLabel}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
        </DropdownMenuTrigger>
        {headerCommitSha !== null ? (
          selectedCommitUrl ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <a
                    href={selectedCommitUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 font-mono text-xs text-muted-foreground underline underline-offset-4"
                    onClick={(event) => openCommitUrl(event, selectedCommitUrl)}
                  />
                }
              >
                {headerCommitSha.slice(0, 7)}
              </TooltipTrigger>
              <TooltipPopup side="top">{selectedCommitUrl}</TooltipPopup>
            </Tooltip>
          ) : (
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {headerCommitSha.slice(0, 7)}
            </span>
          )
        ) : null}
        <DropdownMenuContent align="start">
          <DropdownMenuRadioGroup value={selectedScopeValue} onValueChange={selectScopeValue}>
            {turnDiffsOnly ? null : (
              <>
                <DropdownMenuRadioItem value="branch" closeOnClick>
                  <span>
                    <T>Changes</T>
                  </span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="unstaged" closeOnClick>
                  <span>
                    <T>Uncommitted</T>
                  </span>
                </DropdownMenuRadioItem>
              </>
            )}
            <DropdownMenuRadioItem value="latest" closeOnClick>
              <span>
                <T>Latest turn</T>
              </span>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <T context="agent turn">Turn</T>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={selectedTurnValue} onValueChange={selectScopeValue}>
                {orderedTurnDiffSummaries.map((summary) => {
                  const turnCount = summary.checkpointTurnCount;
                  return (
                    <DropdownMenuRadioItem
                      key={summary.runId}
                      value={`turn:${summary.runId}`}
                      closeOnClick
                    >
                      <span className="flex items-center gap-2">
                        <span>
                          <T>
                            Turn <Var>{turnCount}</Var>
                          </T>
                        </span>
                        <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                          {formatShortTimestamp(summary.completedAt, settings.timestampFormat)}
                        </span>
                      </span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {turnDiffsOnly ? null : (
            <DropdownMenuSub
              onOpenChange={(open) => {
                setOpenCommitMenu(open ? (branchCommitsQuery.data ?? null) : null);
                if (!open) return;
                // The menu keeps the list it opened with; the refreshed one shows next time.
                branchCommitsQuery.refresh();
              }}
            >
              <DropdownMenuSubTrigger>
                <T>Commits</T>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="max-h-80 max-w-96">
                <DropdownMenuRadioGroup
                  value={selectedCommitValue}
                  onValueChange={selectScopeValue}
                >
                  {branchCommits?.commits.map((commit) => {
                    const commitUrl = projectCommitUrl(commitLinkIdentity, commit.sha);
                    return (
                      <div
                        key={commit.sha}
                        className={cn(
                          "flex items-center rounded-sm hover:bg-accent has-data-highlighted:bg-accent has-focus-visible:bg-accent [&_[data-checked]]:bg-transparent [&_[data-highlighted]]:bg-transparent",
                          selectedCommitSha === commit.sha && "bg-foreground/[0.08]",
                        )}
                      >
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <DropdownMenuRadioItem
                                className="min-w-0 flex-1"
                                value={`commit:${commit.sha}`}
                                closeOnClick
                              />
                            }
                          >
                            <span className="flex items-center gap-3">
                              <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
                              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                {formatRelativeTimeLabel(commit.committedAt, undefined, messages)}
                              </span>
                            </span>
                          </TooltipTrigger>
                          <TooltipPopup side="right" className="max-w-80">
                            {commit.subject}
                          </TooltipPopup>
                        </Tooltip>
                        {commitUrl ? (
                          <DropdownMenuItem
                            className="shrink-0"
                            render={
                              <a
                                href={commitUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={gt("Open commit {sha}", {
                                  sha: commit.sha.slice(0, 7),
                                })}
                              />
                            }
                            onClick={(event) => openCommitUrl(event, commitUrl)}
                          >
                            <span className="font-mono text-xs text-muted-foreground underline underline-offset-4">
                              {commit.sha.slice(0, 7)}
                            </span>
                          </DropdownMenuItem>
                        ) : (
                          <span className="shrink-0 px-2 font-mono text-xs text-muted-foreground">
                            {commit.sha.slice(0, 7)}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </DropdownMenuRadioGroup>
                {branchCommitsQuery.error ? (
                  <DropdownMenuItem disabled>{branchCommitsQuery.error}</DropdownMenuItem>
                ) : !canReadFiles ? (
                  <DropdownMenuItem disabled>
                    {fileAccess.isPending
                      ? gt("Checking file access...")
                      : (fileAccess.error ?? gt("This connection cannot read local diffs."))}
                  </DropdownMenuItem>
                ) : branchCommits === null ? (
                  <DropdownMenuItem disabled>
                    <T>Loading commits...</T>
                  </DropdownMenuItem>
                ) : branchCommits.commits.length === 0 ? (
                  <DropdownMenuItem disabled>
                    <T>No commits on this branch.</T>
                  </DropdownMenuItem>
                ) : branchCommits.truncated ? (
                  <DropdownMenuItem disabled>
                    {gt(
                      "{count, plural, one {Showing latest {count} commits} other {Showing latest {count} commits}}",
                      { count: branchCommits.commits.length },
                    )}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {isGitSelection && gitRepositories.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="xs" variant="ghost-muted" />}
            className="min-w-14 max-w-48 shrink"
            aria-label={gt("Repository: {name}", {
              name: gitRepository?.name ?? threadFolderName,
            })}
          >
            <span className="truncate">{gitRepository?.name ?? threadFolderName}</span>
            <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 max-w-72">
            <DropdownMenuRadioGroup
              value={gitRepository?.repositoryPath ?? THREAD_FOLDER}
              onValueChange={selectGitRepository}
            >
              {threadFolderIsRepo ? (
                <DropdownMenuRadioItem value={THREAD_FOLDER} closeOnClick>
                  <span className="min-w-0 truncate">{threadFolderName}</span>
                </DropdownMenuRadioItem>
              ) : null}
              {gitRepositories.map((repository) => (
                <DropdownMenuRadioItem
                  key={repository.repositoryPath}
                  value={repository.repositoryPath}
                  closeOnClick
                >
                  <span className="min-w-0 truncate">{repository.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {repositorySections.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="xs" variant="ghost-muted" />}
            className="min-w-14 max-w-48 shrink"
            aria-label={gt("Repository: {name}", {
              name: selectedSection?.name ?? gt("All repositories"),
            })}
          >
            <span className="truncate">{selectedSection?.name ?? gt("All repositories")}</span>
            <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 max-w-72">
            <DropdownMenuRadioGroup
              value={selectedSection?.key ?? ALL_REPOSITORIES}
              onValueChange={selectRepository}
            >
              <DropdownMenuRadioItem value={ALL_REPOSITORIES} closeOnClick>
                <span>
                  <T>All repositories</T>
                </span>
              </DropdownMenuRadioItem>
              {repositorySections.map((section) => (
                <DropdownMenuRadioItem key={section.key} value={section.key} closeOnClick>
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="min-w-0 truncate">{section.name}</span>
                    {section.relativePath !== "" && section.relativePath !== section.name ? (
                      <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
                        {section.relativePath}
                      </span>
                    ) : null}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {canSelectBranchBase && (
        <div
          className="flex min-w-0 max-w-full items-center gap-2 overflow-hidden text-xs text-muted-foreground"
          aria-label={gt("Comparing {head} against {base}", {
            head: comparisonHeadRef,
            base: comparisonBaseRef,
          })}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                // Too narrow for both refs, keep the target readable and drop the head, which
                // is the thread's own branch.
                <span className="flex min-w-[min(3rem,calc(100%-2.75rem))] items-center gap-2 overflow-hidden @max-[20rem]/diff-refs:hidden" />
              }
            >
              <span className="min-w-0 max-w-48 truncate">{comparisonHeadRef}</span>
              <ArrowRightIcon className="size-3.5 shrink-0 opacity-70" />
            </TooltipTrigger>
            <TooltipPopup side="top">{`${comparisonHeadRef} → ${comparisonBaseRef}`}</TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={<span aria-hidden className="hidden @max-[20rem]/diff-refs:inline" />}
            >
              <T>vs</T>
            </TooltipTrigger>
            <TooltipPopup side="top">{`${comparisonHeadRef} → ${comparisonBaseRef}`}</TooltipPopup>
          </Tooltip>
          <Combobox
            items={baseRefItems}
            filteredItems={filteredBaseRefItems}
            value={selectedBaseRef ?? AUTOMATIC_BASE_REF}
            onOpenChange={(open) => {
              if (!open) setBaseRefQuery("");
            }}
            onValueChange={(value) => {
              if (!value) return;
              selectBranchBaseRef(value === AUTOMATIC_BASE_REF ? null : value);
            }}
          >
            <ComboboxTrigger
              render={<Button variant="ghost-muted" size="xs" />}
              className="min-w-9 max-w-48 shrink-0"
              aria-label={gt("Change comparison target. Currently {base}", {
                base: comparisonBaseRef,
              })}
            >
              <span className="min-w-0 truncate">{comparisonBaseRef}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
            </ComboboxTrigger>
            <ComboboxPopup
              align="start"
              className="w-72 min-w-0 max-w-[calc(100vw-1rem)] overflow-hidden"
            >
              <ComboboxSearchInput
                placeholder={gt("Search refs...")}
                value={baseRefQuery}
                onChange={(event) => setBaseRefQuery(event.target.value)}
              />
              <div className="grid shrink-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-2 border-b border-border/70 ps-3 pe-6.5 pt-2 pb-1.5 font-medium text-3xs text-muted-foreground uppercase tracking-wide">
                <span aria-hidden="true" />
                <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_2rem] items-center">
                  <span>
                    <T context="git branch">Branch</T>
                  </span>
                  <span className="text-right">
                    <T context="git remote">Remote</T>
                  </span>
                </div>
              </div>
              <ComboboxEmpty>
                <T>No matching refs.</T>
              </ComboboxEmpty>
              <ComboboxList className="max-h-64 min-w-0 overflow-x-hidden">
                <ComboboxItem
                  className="w-full min-w-0 grid-cols-[1rem_minmax(0,1fr)]"
                  value={AUTOMATIC_BASE_REF}
                >
                  <span className="block min-w-0 truncate">
                    <T context="compare against the default base ref">Automatic</T>
                  </span>
                </ComboboxItem>
                {baseRefChoices.map((choice) => {
                  const item = valueForBaseRefChoice(choice);
                  const hasBoth = choice.local !== null && choice.remote !== null;
                  const useRemote = choice.remote?.name === item;
                  return (
                    <ComboboxItem
                      key={choice.id}
                      className="w-full min-w-0 grid-cols-[1rem_minmax(0,1fr)]"
                      value={item}
                    >
                      <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_2rem] items-center overflow-hidden">
                        <span className="block min-w-0 truncate pe-2">{choice.label}</span>
                        {hasBoth ? (
                          <div
                            className="flex justify-end"
                            onClick={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                          >
                            <Switch
                              aria-label={gt("Use remote version of {ref}", {
                                ref: choice.label,
                              })}
                              checked={useRemote}
                              className="[--thumb-size:--spacing(3)]"
                              onCheckedChange={(checked) => {
                                const nextRef = checked ? choice.remote?.name : choice.local?.name;
                                if (nextRef) selectBranchBaseRef(nextRef);
                              }}
                            />
                          </div>
                        ) : choice.remote ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span className="flex justify-end text-muted-foreground">
                                  <CheckIcon
                                    role="img"
                                    aria-label={gt("Remote only")}
                                    className="size-3"
                                  />
                                </span>
                              }
                            />
                            <TooltipPopup side="top">
                              <T>Remote only</T>
                            </TooltipPopup>
                          </Tooltip>
                        ) : null}
                      </div>
                    </ComboboxItem>
                  );
                })}
              </ComboboxList>
            </ComboboxPopup>
          </Combobox>
        </div>
      )}
    </div>
  );
}
