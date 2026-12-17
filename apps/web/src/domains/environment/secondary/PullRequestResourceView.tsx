import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { PrResourceRef } from "@exodus/contracts/protocol/resource-ref";
import {
  IssueTrackerKind,
  type PullRequestChecks,
  type PullRequestDetail,
  type PullRequestDiffResult,
  type PullRequestListEntry,
  type PullRequestListResult,
  type PullRequestListState,
  type PullRequestRef,
} from "@exodus/contracts/workspace";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { openExternalUrl } from "~/host/localApi";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import {
  isPullRequestBrowserResource,
  makeIssueBrowserResource,
  type ViewProps,
} from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/rpc/environmentQuery";
import { pullRequestEnvironment } from "~/environments/workspace/sourceControl";
import {
  CheckCircle,
  Clock,
  Cloud,
  GitMerge,
  GitPullRequest,
  MagnifyingGlass,
  WarningCircle,
  XCircle,
} from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { SourceControlBrowserToolbar } from "./WorkbenchControls";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { PullRequestDetailView } from "./PullRequestDetailView";
import { PullRequestWorkbench } from "./pull-request/PullRequestWorkbench";
import {
  pullRequestTargetKey,
  resolveCurrentPullRequestDetail,
  resolvePullRequestDetailModel,
  type PullRequestWorkbenchModel,
} from "./pullRequestModel";
import "./secondary-views.css";

export { PullRequestDetailView, type PullRequestDetailViewProps } from "./PullRequestDetailView";
export {
  classifyPullRequestError,
  extractReferencedIssueKeys,
  mapPullRequestDiffFiles,
  pullRequestTargetKey,
  resolvePullRequestDetailModel,
  summarizePullRequestChecks,
  type PullRequestChangedFileStatus,
  type PullRequestCheckTone,
  type PullRequestWorkbenchChangedFile,
  type PullRequestWorkbenchCheckItem,
  type PullRequestWorkbenchChecksSummary,
  type PullRequestWorkbenchDetail,
  type PullRequestWorkbenchModel,
  type PullRequestWorkbenchStatus,
} from "./pullRequestModel";

export interface PullRequestWorkbenchQueryOverride {
  readonly detail: EnvironmentQueryView<PullRequestDetail, unknown>;
  readonly checks: EnvironmentQueryView<PullRequestChecks | null, unknown>;
  readonly diff: EnvironmentQueryView<PullRequestDiffResult, unknown>;
  readonly list?: EnvironmentQueryView<PullRequestListResult, unknown> | undefined;
}

export interface ConnectedPullRequestViewProps extends ViewProps<"pr"> {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly interactionStore?:
    | Pick<InteractionTargetStore, "getActiveTarget" | "setDraftSelection">
    | undefined;
  readonly spaceStore?: Pick<SpaceStore, "openResourceInTemporaryLayer"> | undefined;
  readonly onOpenExternal?: ((url: string) => void) | undefined;
  readonly queries?: PullRequestWorkbenchQueryOverride | undefined;
  readonly isOnline?: boolean | undefined;
}

function formatListTimestamp(timestamp: string, locale: string): string {
  const instant = Date.parse(timestamp);
  if (Number.isNaN(instant)) return timestamp;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(instant);
}

function resolvePartialNote(
  issues: PullRequestWorkbenchModel["partialIssues"],
  gt: ReturnType<typeof useGT>,
): string | null {
  const hasChecksIssue = issues.includes("checks");
  const hasFilesIssue = issues.includes("files");
  const hasTruncatedFiles = issues.includes("files_truncated");
  if (hasChecksIssue && hasFilesIssue) {
    return gt("Checks and changed files could not be loaded.");
  }
  if (hasChecksIssue) {
    return gt("Checks could not be loaded.");
  }
  if (hasFilesIssue) {
    return gt("Changed files could not be loaded.");
  }
  if (hasTruncatedFiles) {
    return gt("Showing the first slice of changed files.");
  }
  return null;
}

function resolveListEntryState(
  entry: PullRequestListEntry,
  gt: ReturnType<typeof useGT>,
): { readonly kind: "open" | "merged" | "closed" | "draft"; readonly label: string } {
  if (entry.state === "merged") return { kind: "merged", label: gt("Merged") };
  if (entry.state === "closed") return { kind: "closed", label: gt("Closed") };
  if (entry.isDraft) return { kind: "draft", label: gt("Draft") };
  return { kind: "open", label: gt("Open") };
}

function resolveListChecks(
  checksState: PullRequestListEntry["checksState"],
  gt: ReturnType<typeof useGT>,
) {
  if (checksState === "passing") return { icon: CheckCircle, label: gt("Checks passed") };
  if (checksState === "failing") return { icon: XCircle, label: gt("Checks failed") };
  if (checksState === "pending") return { icon: Clock, label: gt("Checks pending") };
  return null;
}

function PullRequestBrowserPanel({
  resource,
  visible,
  environmentId,
  listQueryOverride,
  onSelectPullRequest,
  onSwitchToIssues,
}: {
  readonly resource: PrResourceRef;
  readonly visible: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly listQueryOverride?: EnvironmentQueryView<PullRequestListResult, unknown> | undefined;
  readonly onSelectPullRequest: (next: PrResourceRef) => void;
  readonly onSwitchToIssues: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const resolveMessages = useMessages();
  const [stateFilter, setStateFilter] = useState<PullRequestListState>("open");
  const [searchQuery, setSearchQuery] = useState("");
  const [author, setAuthor] = useState("");
  const trimmedQuery = searchQuery.trim();

  const liveListQuery = useEnvironmentQuery(
    listQueryOverride === undefined && environmentId !== null
      ? pullRequestEnvironment.list({
          environmentId,
          input: {
            state: stateFilter,
            projectId: resource.projectId,
            ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
            ...(author.length > 0 ? { filters: { author } } : {}),
          },
        })
      : null,
    resolveMessages,
  );

  const listQuery = listQueryOverride ?? liveListQuery;
  const data = listQuery.data;
  const entries = data?.entries ?? [];
  const statsQuery = useEnvironmentQuery(
    listQueryOverride === undefined && environmentId !== null && entries.length > 0
      ? pullRequestEnvironment.listStats({
          environmentId,
          input: {
            refs: entries.slice(0, 500).map((entry) => ({
              projectId: entry.projectId,
              repository: entry.repository,
              number: entry.number,
              ...(entry.host ? { host: entry.host } : {}),
            })),
          },
        })
      : null,
    resolveMessages,
  );
  const authorOptions = useEnvironmentQuery(
    listQueryOverride === undefined && environmentId !== null
      ? pullRequestEnvironment.filterOptions({
          environmentId,
          input: { kind: "authors", projectId: resource.projectId },
        })
      : null,
    resolveMessages,
  );
  const statsByKey = new Map(
    (statsQuery.data?.stats ?? []).map((stat) => [
      `${stat.projectId}:${stat.repository}#${stat.number}`,
      stat,
    ]),
  );
  const unconfiguredProviders =
    data !== null &&
    data.providers.length > 0 &&
    data.providers.every((provider) => !provider.configured);

  const stateItems: ReadonlyArray<SegmentedControlItem<PullRequestListState>> = [
    { id: "open", label: gt("Open") },
    { id: "merged", label: <T>Merged</T> },
    { id: "closed", label: <T>Closed</T> },
    { id: "all", label: <T>All</T> },
  ];

  return (
    <section
      data-slot="secondary-resource-view"
      data-resource-kind="pr"
      data-pr-mode="list"
      data-visible={visible ? "true" : "false"}
      aria-label={gt("Pull requests")}
    >
      <SourceControlBrowserToolbar
        view="pr"
        onSwitch={onSwitchToIssues}
        actions={
          <div data-slot="secondary-resource-actions">
            {environmentId !== null ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Refresh pull requests")}
                disabled={listQuery.isPending}
                onClick={listQuery.refresh}
              >
                <RefreshIcon size="sm" refreshing={listQuery.isPending} />
              </Button>
            ) : null}
          </div>
        }
      >
        <SegmentedControl<PullRequestListState>
          variant="text"
          ariaLabel={gt("Pull request state filter")}
          size="sm"
          items={stateItems}
          value={stateFilter}
          onValueChange={setStateFilter}
        />
        <div data-slot="sc-search-wrap">
          <MagnifyingGlass size={13} aria-hidden="true" data-slot="sc-search-icon" />
          <Input
            size="compact"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.currentTarget.value)}
            placeholder={gt("Search pull requests")}
            aria-label={gt("Search pull requests")}
          />
        </div>
        {(authorOptions.data?.authors.length ?? 0) > 0 ? (
          <select
            aria-label={gt("Author")}
            value={author}
            onChange={(event) => setAuthor(event.currentTarget.value)}
          >
            <option value="">{gt("Any author")}</option>
            {authorOptions.data?.authors.map((actor) => (
              <option key={actor.login} value={actor.login}>
                {actor.login}
              </option>
            ))}
          </select>
        ) : null}
      </SourceControlBrowserToolbar>

      {environmentId === null ? (
        <div data-slot="pr-state-panel" role="status">
          <span data-slot="pr-state-icon" data-tone="muted">
            <Cloud size={22} weight="light" aria-hidden="true" />
          </span>
          <p data-slot="pr-state-title">
            <T>Connection unavailable</T>
          </p>
          <p data-slot="pr-state-desc">
            <T>Reconnect to the environment to browse pull requests.</T>
          </p>
        </div>
      ) : listQuery.isPending && data === null ? (
        <div data-slot="pr-skeleton" aria-busy="true" aria-label={gt("Loading pull requests")}>
          <span data-slot="pr-skeleton-line" data-size="title" />
          <span data-slot="pr-skeleton-line" data-size="wide" />
          <span data-slot="pr-skeleton-line" data-size="medium" />
        </div>
      ) : listQuery.error !== null && data === null ? (
        <div data-slot="pr-state-panel" role="alert">
          <span data-slot="pr-state-icon" data-tone="error">
            <WarningCircle size={22} weight="light" aria-hidden="true" />
          </span>
          <p data-slot="pr-state-title">
            <T>Unable to load pull requests</T>
          </p>
          <p data-slot="pr-state-desc">{listQuery.error}</p>
          <Button size="xs" variant="secondary" onClick={listQuery.refresh}>
            <T>Retry</T>
          </Button>
        </div>
      ) : unconfiguredProviders ? (
        <div data-slot="pr-state-panel" role="status">
          <span data-slot="pr-state-icon" data-tone="muted">
            <GitPullRequest size={22} weight="light" aria-hidden="true" />
          </span>
          <p data-slot="pr-state-title">
            <T>Source control host not configured</T>
          </p>
          <p data-slot="pr-state-desc">
            {data.providers[0]?.detail ??
              gt(
                "Connect your Git host CLI or credentials to browse pull requests for this project.",
              )}
          </p>
        </div>
      ) : entries.length === 0 ? (
        <div data-slot="pr-state-panel" role="status">
          <span data-slot="pr-state-icon" data-tone="muted">
            <GitPullRequest size={22} weight="light" aria-hidden="true" />
          </span>
          <p data-slot="pr-state-title">
            <T>No pull requests found</T>
          </p>
          <p data-slot="pr-state-desc">
            {trimmedQuery.length > 0 ? (
              <T>Try adjusting the search query or state filter.</T>
            ) : (
              <T>There are no matching pull requests for this project.</T>
            )}
          </p>
        </div>
      ) : (
        <div data-slot="sc-list" role="list" aria-label={gt("Pull requests")}>
          {entries.map((entry) => {
            const pill = resolveListEntryState(entry, gt);
            const checks = resolveListChecks(entry.checksState, gt);
            const stat = statsByKey.get(`${entry.projectId}:${entry.repository}#${entry.number}`);
            return (
              <button
                key={`${entry.host}:${entry.repository}#${entry.number}`}
                type="button"
                role="listitem"
                data-slot="sc-list-row"
                onClick={() =>
                  onSelectPullRequest({
                    kind: "pr",
                    projectId: entry.projectId,
                    repository: entry.repository,
                    number: entry.number,
                    host: entry.host,
                  })
                }
              >
                <div data-slot="sc-list-row-top">
                  {entry.state === "merged" ? (
                    <GitMerge size={14} aria-hidden="true" data-slot="pr-toolbar-icon" />
                  ) : (
                    <GitPullRequest size={14} aria-hidden="true" data-slot="pr-toolbar-icon" />
                  )}
                  <span data-slot="sc-list-key">#{entry.number}</span>
                  <span data-slot="sc-list-title">{entry.title}</span>
                  {stat ? (
                    <span data-slot="pr-list-stat">
                      +{stat.additions} −{stat.deletions}
                    </span>
                  ) : null}
                  <span data-slot="pr-state-pill" data-pr-state={pill.kind}>
                    {pill.label}
                  </span>
                </div>
                <div data-slot="sc-list-row-meta">
                  {entry.author ? <span>{entry.author.name ?? entry.author.login}</span> : null}
                  <span data-slot="pr-branch-pill">
                    <span data-slot="pr-branch-name">{entry.headBranch}</span>
                    <span data-slot="pr-branch-arrow" aria-hidden="true">
                      →
                    </span>
                    <span data-slot="pr-branch-name">{entry.baseBranch}</span>
                  </span>
                  {checks ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={<span />}
                        data-slot="pr-list-checks"
                        data-state={entry.checksState}
                      >
                        <checks.icon size={14} aria-hidden="true" />
                        <span className="sr-only">{checks.label}</span>
                      </TooltipTrigger>
                      <TooltipPopup>{checks.label}</TooltipPopup>
                    </Tooltip>
                  ) : null}
                  <time dateTime={entry.updatedAt} className="tabular-nums">
                    {formatListTimestamp(entry.updatedAt, locale)}
                  </time>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function ConnectedPullRequestView(props: ConnectedPullRequestViewProps) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const environmentId =
    props.environmentId !== undefined ? props.environmentId : primaryEnvironmentId;
  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const spaceStore = props.spaceStore ?? defaultSpaceStore;

  const incomingKey = pullRequestTargetKey(environmentId, props.resource);
  const [browseState, setBrowseState] = useState<{
    readonly sourceKey: string;
    readonly mode: "list" | "detail";
    readonly selectedResource: PrResourceRef;
  }>(() => ({
    sourceKey: incomingKey,
    mode: isPullRequestBrowserResource(props.resource) ? "list" : "detail",
    selectedResource: props.resource,
  }));

  const currentMode =
    browseState.sourceKey === incomingKey
      ? browseState.mode
      : isPullRequestBrowserResource(props.resource)
        ? "list"
        : "detail";
  const activeResource =
    browseState.sourceKey === incomingKey ? browseState.selectedResource : props.resource;

  const useLiveDetailQueries =
    currentMode === "detail" && props.queries === undefined && environmentId !== null;

  const queryInput: PullRequestRef = {
    projectId: activeResource.projectId,
    allowStale: false,
    ...(activeResource.host !== undefined ? { host: activeResource.host } : {}),
    repository: activeResource.repository,
    number: activeResource.number,
  };

  const liveDetailQuery = useEnvironmentQuery(
    useLiveDetailQueries
      ? pullRequestEnvironment.detail({
          environmentId,
          input: queryInput,
        })
      : null,
    resolveMessages,
  );

  const liveDetail =
    currentMode === "detail"
      ? resolveCurrentPullRequestDetail(liveDetailQuery, activeResource)
      : null;
  const hasCurrentDetail = liveDetail !== null;

  const liveChecksQuery = useEnvironmentQuery(
    useLiveDetailQueries && hasCurrentDetail
      ? pullRequestEnvironment.checks({
          environmentId,
          input: queryInput,
        })
      : null,
    resolveMessages,
  );

  const liveDiffQuery = useEnvironmentQuery(
    useLiveDetailQueries && hasCurrentDetail
      ? pullRequestEnvironment.diff({
          environmentId,
          input: {
            ...queryInput,
            ...(liveDetail?.headSha === undefined ? {} : { cacheHeadSha: liveDetail.headSha }),
          },
        })
      : null,
    resolveMessages,
  );

  const hasIssuesTab = props.tabs?.some(
    ({ resource }) => resource.kind === "issue" && resource.projectId === activeResource.projectId,
  );
  const handleSwitchToIssues = () => {
    spaceStore.openResourceInTemporaryLayer(makeIssueBrowserResource(activeResource.projectId));
  };

  if (currentMode === "list") {
    return (
      <PullRequestBrowserPanel
        resource={activeResource}
        visible={props.visible}
        environmentId={environmentId}
        listQueryOverride={props.queries?.list}
        onSelectPullRequest={(next) =>
          setBrowseState({ sourceKey: incomingKey, mode: "detail", selectedResource: next })
        }
        onSwitchToIssues={hasIssuesTab ? undefined : handleSwitchToIssues}
      />
    );
  }

  const detailQuery = props.queries?.detail ?? liveDetailQuery;
  const checksQuery = props.queries?.checks ?? liveChecksQuery;
  const diffQuery = props.queries?.diff ?? liveDiffQuery;

  const model = resolvePullRequestDetailModel({
    environmentId,
    resource: activeResource,
    detailQuery,
    checksQuery,
    diffQuery,
    isOnline: props.isOnline ?? (typeof navigator !== "undefined" ? navigator.onLine : true),
  });

  const targetKey = pullRequestTargetKey(environmentId, activeResource);
  const partialNote = resolvePartialNote(model.partialIssues, gt);
  const checksFailed = model.partialIssues.includes("checks");
  const filesFailed = model.partialIssues.includes("files");
  const canRetry =
    environmentId !== null && (model.status !== "partial" || checksFailed || filesFailed);
  const filesLoading =
    model.detail !== null &&
    model.detail.changedFilesCount > 0 &&
    model.detail.changedFiles.length === 0 &&
    diffQuery.isPending &&
    diffQuery.error === null;

  const handleRefresh = () => {
    detailQuery.refresh();
    if (model.detail !== null) {
      checksQuery.refresh();
      diffQuery.refresh();
    }
  };

  const handleRetry = () => {
    if (model.status === "partial") {
      if (checksFailed) checksQuery.refresh();
      if (filesFailed) diffQuery.refresh();
      return;
    }
    detailQuery.refresh();
  };

  const handleReferenceInChat = () => {
    const active = interactionStore.getActiveTarget();
    if (active === null) return;
    interactionStore.setDraftSelection(active.conversationId, {
      resource: activeResource,
      label: gt("PR #{number} ({repository})", {
        number: activeResource.number,
        repository: activeResource.repository,
      }),
      excerpt: "",
    });
  };

  const handleOpenFile = (path: string) => {
    spaceStore.openResourceInTemporaryLayer({
      kind: "file",
      projectId: activeResource.projectId,
      path,
    });
  };

  const handleOpenDiff = () => {
    const baseRef = model.detail?.baseBranch;
    spaceStore.openResourceInTemporaryLayer({
      kind: "diff",
      projectId: activeResource.projectId,
      scope: baseRef ? { kind: "branch_range", baseRef } : { kind: "branch_range" },
    });
  };

  const handleOpenLinkedIssue = (issueKey: string) => {
    const tracker = IssueTrackerKind.make(model.detail?.provider ?? "github");
    spaceStore.openResourceInTemporaryLayer({
      kind: "issue",
      projectId: activeResource.projectId,
      tracker,
      scope: activeResource.repository,
      key: issueKey,
      ...(activeResource.host !== undefined ? { host: activeResource.host } : {}),
    });
  };

  const openUrl = (url: string) => {
    if (props.onOpenExternal) {
      props.onOpenExternal(url);
      return;
    }
    openExternalUrl(url);
  };

  const externalUrl = model.detail?.url ?? null;
  const handleOpenExternal = externalUrl !== null ? () => openUrl(externalUrl) : undefined;

  return (
    <PullRequestDetailView
      key={targetKey}
      resource={activeResource}
      visible={props.visible}
      status={model.status}
      detail={model.detail}
      checks={model.checks}
      partialNote={partialNote}
      errorMessage={model.errorMessage}
      isRefreshing={model.isRefreshing}
      filesLoading={filesLoading}
      onBackToList={() =>
        setBrowseState({ sourceKey: incomingKey, mode: "list", selectedResource: activeResource })
      }
      onSwitchToIssues={hasIssuesTab ? undefined : handleSwitchToIssues}
      onOpenLinkedIssue={handleOpenLinkedIssue}
      onRetry={canRetry ? handleRetry : undefined}
      onRefresh={environmentId !== null ? handleRefresh : undefined}
      onOpenExternal={handleOpenExternal}
      onOpenExternalUrl={openUrl}
      onOpenFile={handleOpenFile}
      onOpenDiff={handleOpenDiff}
      onReferenceInChat={handleReferenceInChat}
      workbench={
        useLiveDetailQueries && liveDetail && model.detail ? (
          <PullRequestWorkbench
            environmentId={environmentId}
            reference={queryInput}
            detail={liveDetail}
            files={model.detail.changedFiles}
            patch={diffQuery.isSuccess && !diffQuery.isPending ? diffQuery.data?.patch : undefined}
            refreshing={liveDetailQuery.isPending}
            refresh={handleRefresh}
          />
        ) : undefined
      }
    />
  );
}

/** Mounted resource view for `ResourceRef` kind `"pr"`. Default export only. */
export default function PullRequestResourceView(props: ViewProps<"pr">) {
  return <ConnectedPullRequestView {...props} />;
}
