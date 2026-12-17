import type { PrResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, useLocale } from "gt-react";
import { useState, type ReactNode } from "react";

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import {
  resolveDiffStatusBadge,
  splitDisplayPath,
} from "~/domains/git/diff-surface/diffSurfaceTypes";
import {
  ArrowSquareOut,
  Bug,
  CaretDown,
  CaretLeft,
  CaretRight,
  ChatCircle,
  Cloud,
  File,
  GitDiff,
  GitMerge,
  GitPullRequest,
  Info,
  Lock,
  WarningCircle,
} from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";
import type {
  PullRequestWorkbenchChangedFile,
  PullRequestWorkbenchChecksSummary,
  PullRequestWorkbenchDetail,
  PullRequestWorkbenchStatus,
} from "./pullRequestModel";
import "./secondary-views.css";

export interface PullRequestDetailViewProps {
  readonly resource: PrResourceRef;
  readonly visible: boolean;
  readonly status: PullRequestWorkbenchStatus;
  readonly detail?: PullRequestWorkbenchDetail | null | undefined;
  readonly checks?: PullRequestWorkbenchChecksSummary | null | undefined;
  readonly partialNote?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly isRefreshing?: boolean | undefined;
  readonly filesLoading?: boolean | undefined;
  readonly onBackToList?: (() => void) | undefined;
  readonly onSwitchToIssues?: (() => void) | undefined;
  readonly onOpenLinkedIssue?: ((issueKey: string) => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onOpenExternal?: (() => void) | undefined;
  readonly onOpenExternalUrl?: ((url: string) => void) | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
  readonly onOpenDiff?: ((path?: string) => void) | undefined;
  readonly onReferenceInChat?: (() => void) | undefined;
  readonly workbench?: ReactNode;
}

function formatUpdatedAt(timestamp: string, locale: string): string {
  const instant = Date.parse(timestamp);
  if (Number.isNaN(instant)) return timestamp;
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(instant);
}

function resolveStatePill(
  detail: PullRequestWorkbenchDetail,
  gt: ReturnType<typeof useGT>,
): { readonly kind: "open" | "merged" | "closed" | "draft"; readonly label: string } {
  if (detail.state === "merged") {
    return { kind: "merged", label: gt("Merged") };
  }
  if (detail.state === "closed") {
    return { kind: "closed", label: gt("Closed") };
  }
  if (detail.isDraft) {
    return { kind: "draft", label: gt("Draft") };
  }
  return { kind: "open", label: gt("Open") };
}

function PullRequestToolbar({
  resource,
  detail,
  isRefreshing,
  onBackToList,
  onSwitchToIssues,
  onReferenceInChat,
  onOpenExternal,
  onRefresh,
}: Pick<
  PullRequestDetailViewProps,
  | "resource"
  | "detail"
  | "isRefreshing"
  | "onBackToList"
  | "onSwitchToIssues"
  | "onReferenceInChat"
  | "onOpenExternal"
  | "onRefresh"
>) {
  const gt = useGT();
  const statePill = detail ? resolveStatePill(detail, gt) : null;
  const isMerged = detail?.state === "merged";

  return (
    <header data-slot="pr-toolbar">
      <div data-slot="pr-toolbar-identity">
        {onBackToList ? (
          <Button
            size="micro"
            variant="ghost"
            onClick={onBackToList}
            aria-label={gt("All pull requests")}
            title={gt("All pull requests")}
          >
            <CaretLeft size={13} aria-hidden="true" />
            <span data-slot="sc-back-label">
              <T>All PRs</T>
            </span>
          </Button>
        ) : null}
        {isMerged ? (
          <GitMerge size={15} aria-hidden="true" data-slot="pr-toolbar-icon" />
        ) : (
          <GitPullRequest size={15} aria-hidden="true" data-slot="pr-toolbar-icon" />
        )}
        <span data-slot="pr-toolbar-number">#{resource.number}</span>
        {statePill ? (
          <span data-slot="pr-state-pill" data-pr-state={statePill.kind}>
            {statePill.label}
          </span>
        ) : null}
        <span data-slot="pr-toolbar-repo">{resource.repository}</span>
      </div>

      <div data-slot="secondary-resource-actions">
        {onSwitchToIssues ? (
          <Button size="micro" variant="ghost" onClick={onSwitchToIssues}>
            <Bug size={13} aria-hidden="true" />
            <T>Issues</T>
          </Button>
        ) : null}

        {onReferenceInChat ? (
          <Button size="micro" variant="ghost" onClick={onReferenceInChat}>
            <ChatCircle size={13} aria-hidden="true" />
            <T>Reference in chat</T>
          </Button>
        ) : null}

        {onOpenExternal ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Open external link")}
                  onClick={onOpenExternal}
                />
              }
            >
              <ArrowSquareOut size={14} aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup side="bottom" sideOffset={4}>
              <T>Open external link</T>
            </TooltipPopup>
          </Tooltip>
        ) : null}

        {onRefresh ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Refresh pull request")}
                  disabled={isRefreshing}
                  onClick={onRefresh}
                />
              }
            >
              <RefreshIcon size="sm" refreshing={isRefreshing ?? false} />
            </TooltipTrigger>
            <TooltipPopup side="bottom" sideOffset={4}>
              <T>Refresh</T>
            </TooltipPopup>
          </Tooltip>
        ) : null}
      </div>
    </header>
  );
}

function PullRequestSkeleton() {
  const gt = useGT();
  return (
    <div data-slot="pr-skeleton" aria-busy="true" aria-label={gt("Loading pull request")}>
      <span data-slot="pr-skeleton-line" data-size="title" />
      <span data-slot="pr-skeleton-line" data-size="meta" />
      <span data-slot="pr-skeleton-line" data-size="wide" />
      <span data-slot="pr-skeleton-line" data-size="medium" />
      <span data-slot="pr-skeleton-line" data-size="wide" />
    </div>
  );
}

function PullRequestStatePanel({
  status,
  errorMessage,
  onRetry,
  onOpenExternal,
}: Pick<PullRequestDetailViewProps, "errorMessage" | "onRetry" | "onOpenExternal"> & {
  readonly status: "not_found" | "unauthorized" | "offline" | "error";
}) {
  const gt = useGT();

  const stateConfig =
    status === "not_found"
      ? {
          icon: <GitPullRequest size={22} weight="light" aria-hidden="true" />,
          tone: "muted" as const,
          title: <T>Pull request not found</T>,
          description:
            errorMessage ?? gt("This pull request could not be found in the repository."),
        }
      : status === "unauthorized"
        ? {
            icon: <Lock size={22} weight="light" aria-hidden="true" />,
            tone: "warning" as const,
            title: <T>Authentication required</T>,
            description:
              errorMessage ?? gt("Sign in to the source control host to view this pull request."),
          }
        : status === "offline"
          ? {
              icon: <Cloud size={22} weight="light" aria-hidden="true" />,
              tone: "muted" as const,
              title: <T>Connection unavailable</T>,
              description:
                errorMessage ?? gt("Reconnect to the environment to load this pull request."),
            }
          : {
              icon: <WarningCircle size={22} weight="light" aria-hidden="true" />,
              tone: "error" as const,
              title: <T>Unable to load pull request</T>,
              description: errorMessage ?? gt("The pull request details could not be loaded."),
            };

  return (
    <div
      data-slot="pr-state-panel"
      data-pr-state-kind={status}
      role={status === "error" || status === "unauthorized" ? "alert" : "status"}
    >
      <span data-slot="pr-state-icon" data-tone={stateConfig.tone}>
        {stateConfig.icon}
      </span>
      <p data-slot="pr-state-title">{stateConfig.title}</p>
      <p data-slot="pr-state-desc">{stateConfig.description}</p>
      {onRetry || onOpenExternal ? (
        <div data-slot="pr-state-actions">
          {onRetry ? (
            <Button size="xs" variant="secondary" onClick={onRetry}>
              <T>Retry</T>
            </Button>
          ) : null}
          {onOpenExternal ? (
            <Button size="xs" variant="ghost" onClick={onOpenExternal}>
              <ArrowSquareOut size={13} aria-hidden="true" />
              <T>Open external</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PullRequestChecksStrip({
  checks,
  onOpenExternalUrl,
}: {
  readonly checks: PullRequestWorkbenchChecksSummary;
  readonly onOpenExternalUrl?: ((url: string) => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(checks.failed > 0 || checks.pending > 0);
  if (checks.total === 0) return null;

  return (
    <section data-slot="pr-checks" aria-label={gt("Checks")}>
      <button
        type="button"
        data-slot="pr-checks-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span data-slot="pr-checks-summary">
          <span data-slot="pr-checks-heading">
            {expanded ? (
              <CaretDown size={12} aria-hidden="true" />
            ) : (
              <CaretRight size={12} aria-hidden="true" />
            )}
            <T>Checks</T>
          </span>
          <span data-slot="pr-checks-counts">
            {checks.passed > 0 ? (
              <span data-slot="pr-check-count-item">
                <span data-slot="pr-check-dot" data-check-tone="passed" aria-hidden="true" />
                {gt("{count} passed", { count: checks.passed })}
              </span>
            ) : null}
            {checks.failed > 0 ? (
              <span data-slot="pr-check-count-item">
                <span data-slot="pr-check-dot" data-check-tone="failed" aria-hidden="true" />
                {gt("{count} failed", { count: checks.failed })}
              </span>
            ) : null}
            {checks.pending > 0 ? (
              <span data-slot="pr-check-count-item">
                <span data-slot="pr-check-dot" data-check-tone="pending" aria-hidden="true" />
                {gt("{count} pending", { count: checks.pending })}
              </span>
            ) : null}
            {checks.passed === 0 && checks.failed === 0 && checks.pending === 0 ? (
              <span data-slot="pr-check-count-item">
                <span data-slot="pr-check-dot" data-check-tone="neutral" aria-hidden="true" />
                {gt("{count} neutral", { count: checks.total })}
              </span>
            ) : null}
          </span>
        </span>
      </button>

      {expanded ? (
        <div data-slot="pr-checks-list" role="list">
          {checks.items.map((item) => (
            <div key={item.id} data-slot="pr-check-row" role="listitem">
              <span data-slot="pr-check-dot" data-check-tone={item.tone} aria-hidden="true" />
              <span data-slot="pr-check-name">{item.name}</span>
              {item.description ? <span data-slot="pr-check-desc">{item.description}</span> : null}
              {item.url ? (
                <button
                  type="button"
                  data-slot="pr-check-link"
                  aria-label={gt("Open check {name}", { name: item.name })}
                  onClick={() => {
                    if (onOpenExternalUrl) {
                      onOpenExternalUrl(item.url!);
                      return;
                    }
                    if (typeof window !== "undefined") {
                      window.open(item.url!, "_blank", "noopener,noreferrer");
                    }
                  }}
                >
                  <ArrowSquareOut size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function PullRequestChangedFilesSection({
  changedFiles,
  changedFilesCount,
  filesLoading,
  onOpenFile,
  onOpenDiff,
}: {
  readonly changedFiles: ReadonlyArray<PullRequestWorkbenchChangedFile>;
  readonly changedFilesCount: number;
  readonly filesLoading?: boolean | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
  readonly onOpenDiff?: ((path?: string) => void) | undefined;
}) {
  const gt = useGT();
  const displayCount = Math.max(changedFilesCount, changedFiles.length);
  if (displayCount === 0) return null;

  return (
    <section data-slot="pr-files" aria-label={gt("Changed files")}>
      <div data-slot="pr-files-header">
        <span data-slot="pr-files-heading">
          {gt("{count, plural, one {# changed file} other {# changed files}}", {
            count: displayCount,
          })}
        </span>
        {onOpenDiff ? (
          <Button size="micro" variant="ghost" onClick={() => onOpenDiff()}>
            <GitDiff size={13} aria-hidden="true" />
            <T>Open diff</T>
          </Button>
        ) : null}
      </div>

      {changedFiles.length > 0 ? (
        <div data-slot="pr-files-list" role="list">
          {changedFiles.map((file) => {
            const { filename, directory } = splitDisplayPath(file.path);
            const badge = resolveDiffStatusBadge(file.status);
            const handleActivate = () => {
              if (onOpenFile) {
                onOpenFile(file.path);
                return;
              }
              onOpenDiff?.(file.path);
            };
            return (
              <div key={file.path} data-slot="pr-file-row" role="listitem">
                <button
                  type="button"
                  data-slot="pr-file-select"
                  disabled={!onOpenFile && !onOpenDiff}
                  onClick={handleActivate}
                >
                  <File size={13} weight="regular" aria-hidden="true" data-slot="pr-file-icon" />
                  <span data-slot="pr-file-name">{filename}</span>
                  {directory ? (
                    <span data-slot="pr-file-dir" dir="rtl">
                      <bdi>{directory}</bdi>
                    </span>
                  ) : null}
                </button>

                <span data-slot="pr-file-meta">
                  {file.additions > 0 ? (
                    <span data-slot="pr-stat-add">+{file.additions}</span>
                  ) : null}
                  {file.deletions > 0 ? (
                    <span data-slot="pr-stat-del">-{file.deletions}</span>
                  ) : null}
                  {badge ? (
                    <span data-slot="pr-file-status" data-status={file.status}>
                      {badge}
                    </span>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      ) : filesLoading ? (
        <div data-slot="pr-skeleton" aria-busy="true" aria-label={gt("Loading changed files")}>
          <span data-slot="pr-skeleton-line" data-size="wide" />
          <span data-slot="pr-skeleton-line" data-size="medium" />
        </div>
      ) : (
        <p data-slot="pr-files-empty">
          <T>File list unavailable for this pull request.</T>
        </p>
      )}
    </section>
  );
}

export function PullRequestDetailView(props: PullRequestDetailViewProps) {
  const {
    resource,
    visible,
    status,
    detail = null,
    checks = null,
    partialNote,
    errorMessage,
    isRefreshing,
    filesLoading,
    onBackToList,
    onSwitchToIssues,
    onOpenLinkedIssue,
    onRetry,
    onRefresh,
    onOpenExternal,
    onOpenExternalUrl,
    onOpenFile,
    onOpenDiff,
    onReferenceInChat,
  } = props;
  const gt = useGT();
  const locale = useLocale();
  const {
    attachTheme,
    theme: { appearance: resolvedTheme },
  } = useSurfaceTheme();
  const hasDetail = detail !== null && (status === "ready" || status === "partial");

  return (
    <TooltipProvider>
      <section
        ref={attachTheme}
        data-slot="secondary-resource-view"
        data-resource-kind="pr"
        data-pr-status={status}
        data-visible={visible ? "true" : "false"}
        aria-label={gt("Pull request {number}", { number: resource.number })}
      >
        <PullRequestToolbar
          resource={resource}
          detail={hasDetail ? detail : null}
          isRefreshing={isRefreshing}
          onBackToList={onBackToList}
          onSwitchToIssues={onSwitchToIssues}
          onReferenceInChat={onReferenceInChat}
          onOpenExternal={onOpenExternal}
          onRefresh={onRefresh}
        />

        {status === "loading" ? (
          <PullRequestSkeleton />
        ) : hasDetail ? (
          <div data-slot="pr-scroll">
            {status === "partial" ? (
              <div data-slot="pr-partial-note" role="status">
                <span data-slot="pr-partial-note-text">
                  <Info size={14} aria-hidden="true" data-slot="pr-partial-note-icon" />
                  <span>{partialNote ?? gt("Some pull request details could not be loaded.")}</span>
                </span>
                {onRetry ? (
                  <Button size="micro" variant="secondary" onClick={onRetry}>
                    <T>Retry</T>
                  </Button>
                ) : null}
              </div>
            ) : null}

            <div data-slot="pr-header">
              <h2 data-slot="pr-title">{detail.title}</h2>

              <div data-slot="pr-meta-row">
                {detail.author ? <span data-slot="pr-author">{detail.author}</span> : null}

                <span data-slot="pr-branch-pill">
                  <span data-slot="pr-branch-name">{detail.headBranch}</span>
                  <span data-slot="pr-branch-arrow" aria-hidden="true">
                    →
                  </span>
                  <span data-slot="pr-branch-name">{detail.baseBranch}</span>
                </span>

                {detail.updatedAt ? (
                  <time dateTime={detail.updatedAt} className="tabular-nums">
                    {formatUpdatedAt(detail.updatedAt, locale)}
                  </time>
                ) : null}

                <span data-slot="pr-stats-row">
                  <span data-slot="pr-stat-add">+{detail.additions}</span>
                  <span data-slot="pr-stat-del">-{detail.deletions}</span>
                  <span data-slot="pr-stat-files">
                    {"· "}
                    {gt("{count, plural, one {# file} other {# files}}", {
                      count: detail.changedFilesCount,
                    })}
                  </span>
                </span>
              </div>

              {onOpenLinkedIssue && detail.linkedIssueKeys && detail.linkedIssueKeys.length > 0 ? (
                <div data-slot="pr-linked-issues">
                  <span data-slot="pr-linked-issues-label">
                    <T>Linked issues</T>
                  </span>
                  {detail.linkedIssueKeys.map((issueKey) => (
                    <button
                      key={issueKey}
                      type="button"
                      data-slot="pr-linked-issue-chip"
                      onClick={() => onOpenLinkedIssue(issueKey)}
                    >
                      <Bug size={11} aria-hidden="true" />
                      <span>#{issueKey}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {checks && checks.total > 0 ? (
              <PullRequestChecksStrip
                key={`${resource.repository}:${resource.number}:${checks.failed}:${checks.pending}`}
                checks={checks}
                onOpenExternalUrl={onOpenExternalUrl}
              />
            ) : null}

            {detail.body.trim().length > 0 ? (
              <div data-slot="pr-description">
                <ChatMarkdown
                  text={detail.body}
                  cwd={detail.workspaceRoot}
                  theme={resolvedTheme}
                  parseRawHtml={false}
                  lineBreaks
                  headingLevelOffset={2}
                />
              </div>
            ) : null}

            <PullRequestChangedFilesSection
              changedFiles={detail.changedFiles}
              changedFilesCount={detail.changedFilesCount}
              filesLoading={filesLoading}
              onOpenFile={onOpenFile}
              onOpenDiff={onOpenDiff}
            />
            {props.workbench}
          </div>
        ) : (
          <PullRequestStatePanel
            status={status === "ready" || status === "partial" ? "error" : status}
            errorMessage={errorMessage}
            onRetry={onRetry}
            onOpenExternal={onOpenExternal}
          />
        )}
      </section>
    </TooltipProvider>
  );
}
