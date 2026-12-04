import { mergeIssueListPage } from "@exodus/client-runtime/workspace/source-control";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { IssueResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type {
  IssueListEntry,
  IssueListResult,
  IssueListState,
  IssueScopeRef,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState, type FormEvent } from "react";

import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";
import { issueEnvironment } from "~/state/sourceControl";
import { useAtomCommand } from "~/state/use-atom-command";
import { Bug, Cloud, GitPullRequest, MagnifyingGlass, Plus, WarningCircle, X } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";

export function formatIssueTime(timestamp: string, locale: string): string {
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

function formatErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

export function extractIssueFailure(
  result: { readonly _tag: string; readonly cause?: Cause.Cause<unknown> },
  fallback: string,
): string {
  if (result._tag === "Failure" && result.cause !== undefined) {
    return formatErrorMessage(Cause.squash(result.cause), fallback);
  }
  return fallback;
}

function resolveAvailableCreateScopes(data: IssueListResult | null): ReadonlyArray<IssueScopeRef> {
  if (!data) return [];
  const scopes: IssueScopeRef[] = [];
  const seen = new Set<string>();
  const addScope = (scope: IssueScopeRef) => {
    const key = `${scope.projectId}:${scope.tracker}:${scope.host ?? ""}:${scope.scope}`;
    if (seen.has(key)) return;
    seen.add(key);
    scopes.push(scope);
  };
  for (const scope of data.scopes ?? []) addScope(scope);
  for (const entry of data.entries) {
    addScope({
      projectId: entry.projectId,
      tracker: entry.tracker,
      host: entry.host,
      scope: entry.scope,
    });
  }
  return scopes;
}

export interface IssueBrowserPanelProps {
  readonly resource: IssueResourceRef;
  readonly visible: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly listQueryOverride?: EnvironmentQueryView<IssueListResult, unknown> | undefined;
  readonly onSelectIssue: (next: IssueResourceRef) => void;
  readonly onSwitchToPullRequests: () => void;
}

export function IssueBrowserPanel({
  resource,
  visible,
  environmentId,
  listQueryOverride,
  onSelectIssue,
  onSwitchToPullRequests,
}: IssueBrowserPanelProps) {
  const gt = useGT();
  const locale = useLocale();
  const resolveMessages = useMessages();

  const [stateFilter, setStateFilter] = useState<IssueListState>("open");
  const [searchQuery, setSearchQuery] = useState("");
  const [extraPages, setExtraPages] = useState<{
    readonly key: string;
    readonly entries: ReadonlyArray<IssueListEntry>;
    readonly nextCursors: Record<string, string>;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [selectedScopeIndex, setSelectedScopeIndex] = useState(0);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const trimmedQuery = searchQuery.trim();
  const listKey = `${resource.projectId}:${stateFilter}:${trimmedQuery}`;

  const liveListQuery = useEnvironmentQuery(
    listQueryOverride === undefined && environmentId !== null
      ? issueEnvironment.list({
          environmentId,
          input: {
            state: stateFilter,
            projectId: resource.projectId,
            ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
          },
        })
      : null,
    resolveMessages,
  );

  const listPageCmd = useAtomCommand(issueEnvironment.listPage, {
    label: gt("Load more issues"),
    reportFailure: false,
  });
  const createIssueCmd = useAtomCommand(issueEnvironment.create, {
    label: gt("Create issue"),
    reportFailure: false,
  });

  const listQuery = listQueryOverride ?? liveListQuery;
  const data = listQuery.data;
  const heldExtra = extraPages?.key === listKey ? extraPages : null;
  const entries = heldExtra
    ? mergeIssueListPage(data?.entries ?? [], heldExtra.entries)
    : (data?.entries ?? []);
  const activeCursors = heldExtra ? heldExtra.nextCursors : (data?.nextCursors ?? {});
  const hasMore = Object.keys(activeCursors).length > 0;

  const createScopes = resolveAvailableCreateScopes(data);
  const canCreate =
    environmentId !== null &&
    createScopes.length > 0 &&
    (data?.trackers.some(
      (tracker) => tracker.configured && tracker.capabilities?.create !== false,
    ) ??
      true);

  const unconfiguredTrackers =
    data !== null &&
    (data.trackers.length === 0 || data.trackers.every((tracker) => !tracker.configured)) &&
    entries.length === 0;

  const stateItems: ReadonlyArray<SegmentedControlItem<IssueListState>> = [
    { id: "open", label: <T>Open</T> },
    { id: "closed", label: <T>Closed</T> },
    { id: "all", label: <T>All</T> },
  ];

  const suiteItems: ReadonlyArray<SegmentedControlItem<"pr" | "issue">> = [
    {
      id: "pr",
      label: <T>Pull Requests</T>,
      icon: <GitPullRequest size={13} aria-hidden="true" />,
    },
    {
      id: "issue",
      label: <T>Issues</T>,
      icon: <Bug size={13} aria-hidden="true" />,
    },
  ];

  const handleLoadMore = async () => {
    if (environmentId === null || !hasMore || loadingMore) return;
    setLoadingMore(true);
    setActionError(null);
    try {
      const result = await listPageCmd({
        environmentId,
        input: {
          state: stateFilter,
          projectId: resource.projectId,
          ...(trimmedQuery.length > 0 ? { query: trimmedQuery } : {}),
          cursors: activeCursors,
        },
      });
      if (AsyncResult.isSuccess(result)) {
        setExtraPages({
          key: listKey,
          entries: mergeIssueListPage(heldExtra?.entries ?? [], result.value.entries),
          nextCursors: result.value.nextCursors,
        });
      } else {
        setActionError(extractIssueFailure(result, gt("Could not load more issues.")));
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const handleCreateIssue = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedTitle = newTitle.trim();
    const targetScope = createScopes[selectedScopeIndex] ?? createScopes[0];
    if (!trimmedTitle || !targetScope || environmentId === null || creating) return;
    setCreating(true);
    setActionError(null);
    try {
      const result = await createIssueCmd({
        environmentId,
        input: {
          projectId: targetScope.projectId,
          tracker: targetScope.tracker,
          ...(targetScope.host !== undefined ? { host: targetScope.host } : {}),
          scope: targetScope.scope,
          title: trimmedTitle,
          body: newBody,
          labels: [],
          assignees: [],
        },
      });
      if (AsyncResult.isSuccess(result)) {
        setNewTitle("");
        setNewBody("");
        setShowCreateForm(false);
        listQuery.refresh();
        onSelectIssue({
          kind: "issue",
          projectId: targetScope.projectId,
          tracker: targetScope.tracker,
          ...(targetScope.host !== undefined ? { host: targetScope.host } : {}),
          scope: targetScope.scope,
          key: result.value.key,
        });
        return;
      }
      setActionError(extractIssueFailure(result, gt("Could not create issue.")));
    } finally {
      setCreating(false);
    }
  };

  return (
    <section
      data-slot="secondary-resource-view"
      data-resource-kind="issue"
      data-issue-mode="list"
      data-visible={visible ? "true" : "false"}
      aria-label={gt("Issues")}
    >
      <header data-slot="pr-toolbar">
        <SegmentedControl<"pr" | "issue">
          ariaLabel={gt("Source control views")}
          size="sm"
          items={suiteItems}
          value="issue"
          onValueChange={(next) => {
            if (next === "pr") onSwitchToPullRequests();
          }}
        />
        <div data-slot="secondary-resource-actions">
          {canCreate ? (
            <Button
              size="micro"
              variant="secondary"
              onClick={() => setShowCreateForm((open) => !open)}
            >
              <Plus size={12} aria-hidden="true" />
              <T>New issue</T>
            </Button>
          ) : null}
          {environmentId !== null ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Refresh issues")}
              disabled={listQuery.isPending}
              onClick={() => {
                setExtraPages(null);
                listQuery.refresh();
              }}
            >
              <RefreshIcon size="sm" refreshing={listQuery.isPending} />
            </Button>
          ) : null}
        </div>
      </header>

      <div data-slot="sc-browser-controls">
        <SegmentedControl<IssueListState>
          ariaLabel={gt("Issue state filter")}
          size="sm"
          items={stateItems}
          value={stateFilter}
          onValueChange={(next) => {
            setStateFilter(next);
            setExtraPages(null);
          }}
        />
        <div data-slot="sc-search-wrap">
          <MagnifyingGlass size={13} aria-hidden="true" data-slot="sc-search-icon" />
          <Input
            size="compact"
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.currentTarget.value);
              setExtraPages(null);
            }}
            placeholder={gt("Search issues")}
            aria-label={gt("Search issues")}
          />
        </div>
      </div>

      {actionError ? (
        <div data-slot="sc-action-error" role="alert">
          <span>{actionError}</span>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Dismiss error")}
            onClick={() => setActionError(null)}
          >
            <X size={12} />
          </Button>
        </div>
      ) : null}

      {showCreateForm && canCreate ? (
        <form data-slot="issue-create-form" onSubmit={(event) => void handleCreateIssue(event)}>
          {createScopes.length > 1 ? (
            <div data-slot="issue-create-scope-row">
              <label data-slot="issue-create-scope-label" htmlFor="exodus-new-issue-scope">
                <T>Tracker scope</T>
              </label>
              <select
                id="exodus-new-issue-scope"
                data-slot="issue-create-scope-select"
                value={selectedScopeIndex}
                onChange={(event) => setSelectedScopeIndex(Number(event.currentTarget.value))}
                disabled={creating}
              >
                {createScopes.map((scope, index) => (
                  <option
                    key={`${scope.tracker}:${scope.scope}`}
                    value={index}
                  >{`${scope.tracker} · ${scope.scope}`}</option>
                ))}
              </select>
            </div>
          ) : null}
          <Input
            size="compact"
            value={newTitle}
            onChange={(event) => setNewTitle(event.currentTarget.value)}
            placeholder={gt("Issue title")}
            aria-label={gt("Issue title")}
            disabled={creating}
          />
          <textarea
            data-slot="issue-composer-textarea"
            rows={3}
            value={newBody}
            onChange={(event) => setNewBody(event.currentTarget.value)}
            placeholder={gt("Add details (optional Markdown)")}
            aria-label={gt("Issue description")}
            disabled={creating}
          />
          <div data-slot="issue-create-actions">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={creating}
              onClick={() => setShowCreateForm(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button type="submit" size="xs" disabled={creating || newTitle.trim().length === 0}>
              {creating ? <T>Creating…</T> : <T>Create issue</T>}
            </Button>
          </div>
        </form>
      ) : null}

      {environmentId === null ? (
        <div data-slot="pr-state-panel" role="status">
          <span data-slot="pr-state-icon" data-tone="muted">
            <Cloud size={22} weight="light" aria-hidden="true" />
          </span>
          <p data-slot="pr-state-title">
            <T>Connection unavailable</T>
          </p>
          <p data-slot="pr-state-desc">
            <T>Reconnect to the environment to browse issues.</T>
          </p>
        </div>
      ) : listQuery.isPending && data === null ? (
        <div data-slot="pr-skeleton" aria-busy="true" aria-label={gt("Loading issues")}>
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
            <T>Unable to load issues</T>
          </p>
          <p data-slot="pr-state-desc">{listQuery.error}</p>
          <Button size="xs" variant="secondary" onClick={listQuery.refresh}>
            <T>Retry</T>
          </Button>
        </div>
      ) : unconfiguredTrackers ? (
        <div data-slot="pr-state-panel" role="status">
          <span data-slot="pr-state-icon" data-tone="muted">
            <Bug size={22} weight="light" aria-hidden="true" />
          </span>
          <p data-slot="pr-state-title">
            <T>Issue tracker not configured</T>
          </p>
          <p data-slot="pr-state-desc">
            {data.trackers[0]?.detail ??
              gt(
                "Connect a Git host or standalone issue tracker (such as Linear or Jira) to view and file issues for this project.",
              )}
          </p>
        </div>
      ) : entries.length === 0 ? (
        <div data-slot="pr-state-panel" role="status">
          <span data-slot="pr-state-icon" data-tone="muted">
            <Bug size={22} weight="light" aria-hidden="true" />
          </span>
          <p data-slot="pr-state-title">
            <T>No issues found</T>
          </p>
          <p data-slot="pr-state-desc">
            {trimmedQuery.length > 0 ? (
              <T>Try adjusting your search or state filter.</T>
            ) : (
              <T>There are no matching issues for this project.</T>
            )}
          </p>
        </div>
      ) : (
        <div data-slot="sc-list" role="list" aria-label={gt("Issues")}>
          {entries.map((entry) => (
            <button
              key={`${entry.host}:${entry.scope}:${entry.key}`}
              type="button"
              role="listitem"
              data-slot="sc-list-row"
              onClick={() =>
                onSelectIssue({
                  kind: "issue",
                  projectId: entry.projectId,
                  tracker: entry.tracker,
                  host: entry.host,
                  scope: entry.scope,
                  key: entry.key,
                })
              }
            >
              <div data-slot="sc-list-row-top">
                <Bug size={14} aria-hidden="true" data-slot="pr-toolbar-icon" />
                <span data-slot="sc-list-key">{entry.displayKey}</span>
                <span data-slot="sc-list-title">{entry.title}</span>
                <span
                  data-slot="pr-state-pill"
                  data-pr-state={entry.state.category === "closed" ? "closed" : "open"}
                >
                  {entry.state.name}
                </span>
              </div>
              <div data-slot="sc-list-row-meta">
                <Badge variant="secondary" size="sm">
                  {entry.tracker}
                </Badge>
                {entry.labels.slice(0, 3).map((label) => (
                  <Badge key={label.name} variant="secondary" size="sm">
                    {label.name}
                  </Badge>
                ))}
                {entry.assignees.length > 0 ? (
                  <span>
                    {entry.assignees.map((assignee) => assignee.name ?? assignee.login).join(", ")}
                  </span>
                ) : null}
                <time dateTime={entry.updatedAt} className="tabular-nums">
                  {formatIssueTime(entry.updatedAt, locale)}
                </time>
              </div>
            </button>
          ))}
          {hasMore ? (
            <div data-slot="sc-list-footer">
              <Button
                size="xs"
                variant="secondary"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore ? <T>Loading…</T> : <T>Load more issues</T>}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
