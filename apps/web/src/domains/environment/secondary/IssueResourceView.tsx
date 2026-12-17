import { AuthSourceControlWriteScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { IssueResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type {
  IssueComment,
  IssueDetail,
  IssueListResult,
  IssueReactionContent,
  IssueRef,
} from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState, type FormEvent } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { openExternalUrl } from "~/host/localApi";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import {
  isIssueBrowserResource,
  makePullRequestBrowserResource,
  type ViewProps,
} from "~/space/viewRegistry";
import { useEnvironment, usePrimaryEnvironmentId } from "~/environments/environments";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/rpc/environmentQuery";
import { issueEnvironment } from "~/environments/workspace/sourceControl";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import {
  ArrowSquareOut,
  Bug,
  CaretDown,
  CaretLeft,
  ChatCircle,
  Check,
  Cloud,
  GitMerge,
  GitPullRequest,
  Lock,
  WarningCircle,
  X,
} from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { RefreshIcon } from "~/ui/surfaces/RefreshIcon";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";
import { extractIssueFailure, formatIssueTime, IssueBrowserPanel } from "./IssueBrowserPanel";
import { IssueEditing } from "./issue/IssueEditing";
import { IssueRelationships } from "./issue/IssueRelationships";
import { issueTargetKey, resolveIssueDetailStatus } from "./issueModel";
import { useWorkbenchMutation, WorkbenchReactions } from "./WorkbenchControls";
import "./secondary-views.css";

export interface IssueViewQueryOverride {
  readonly list?: EnvironmentQueryView<IssueListResult, unknown> | undefined;
  readonly detail?: EnvironmentQueryView<IssueDetail, unknown> | undefined;
}

export interface ConnectedIssueViewProps extends ViewProps<"issue"> {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly interactionStore?:
    | Pick<InteractionTargetStore, "getActiveTarget" | "setDraftSelection">
    | undefined;
  readonly spaceStore?: Pick<SpaceStore, "openResourceInTemporaryLayer"> | undefined;
  readonly onOpenExternal?: ((url: string) => void) | undefined;
  readonly queries?: IssueViewQueryOverride | undefined;
  readonly isOnline?: boolean | undefined;
}

export function ConnectedIssueView(props: ConnectedIssueViewProps) {
  const gt = useGT();
  const locale = useLocale();
  const resolveMessages = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const {
    attachTheme,
    theme: { appearance: resolvedTheme },
  } = useSurfaceTheme();

  const environmentId =
    props.environmentId !== undefined ? props.environmentId : primaryEnvironmentId;
  const canWrite = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const spaceStore = props.spaceStore ?? defaultSpaceStore;

  const incomingKey = issueTargetKey(environmentId, props.resource);
  const [browseState, setBrowseState] = useState<{
    readonly sourceKey: string;
    readonly mode: "list" | "detail";
    readonly selectedResource: IssueResourceRef;
  }>(() => ({
    sourceKey: incomingKey,
    mode: isIssueBrowserResource(props.resource) ? "list" : "detail",
    selectedResource: props.resource,
  }));

  const currentMode =
    browseState.sourceKey === incomingKey
      ? browseState.mode
      : isIssueBrowserResource(props.resource)
        ? "list"
        : "detail";
  const activeResource =
    browseState.sourceKey === incomingKey ? browseState.selectedResource : props.resource;

  const [commentText, setCommentText] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [updatingState, setUpdatingState] = useState(false);
  const [olderCommentsState, setOlderCommentsState] = useState<{
    readonly targetKey: string;
    readonly detailReadAt: number;
    readonly comments: ReadonlyArray<IssueComment>;
    readonly nextCursor: string | null;
  } | null>(null);
  const [loadingOlderComments, setLoadingOlderComments] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const detailRef: IssueRef = {
    projectId: activeResource.projectId,
    tracker: activeResource.tracker,
    ...(activeResource.host !== undefined ? { host: activeResource.host } : {}),
    scope: activeResource.scope,
    key: activeResource.key,
  };

  const useLiveDetail =
    currentMode === "detail" && props.queries?.detail === undefined && environmentId !== null;

  const liveDetailQuery = useEnvironmentQuery(
    useLiveDetail
      ? issueEnvironment.detail({
          environmentId,
          input: detailRef,
        })
      : null,
    resolveMessages,
  );

  const commentCmd = useAtomCommand(issueEnvironment.comment, {
    label: gt("Add issue comment"),
    reportFailure: false,
  });
  const setStateCmd = useAtomCommand(issueEnvironment.setState, {
    label: gt("Update issue state"),
    reportFailure: false,
  });
  const commentsPageCmd = useAtomCommand(issueEnvironment.comments, {
    label: gt("Load older comments"),
    reportFailure: false,
  });
  const reactCmd = useAtomCommand(issueEnvironment.react, { reportFailure: false });
  const fieldMutation = useWorkbenchMutation(() => {
    liveDetailQuery.refresh();
    setOlderCommentsState(null);
  });

  const hasPullRequestsTab = props.tabs?.some(
    ({ resource }) => resource.kind === "pr" && resource.projectId === activeResource.projectId,
  );
  const handleSwitchToPullRequests = () => {
    spaceStore.openResourceInTemporaryLayer(
      makePullRequestBrowserResource(activeResource.projectId),
    );
  };

  if (currentMode === "list") {
    return (
      <IssueBrowserPanel
        resource={activeResource}
        visible={props.visible}
        environmentId={environmentId}
        listQueryOverride={props.queries?.list}
        onSelectIssue={(next) => {
          setActionError(null);
          setBrowseState({ sourceKey: incomingKey, mode: "detail", selectedResource: next });
        }}
        onSwitchToPullRequests={hasPullRequestsTab ? undefined : handleSwitchToPullRequests}
      />
    );
  }

  const detailQuery = props.queries?.detail ?? liveDetailQuery;
  const resolved = resolveIssueDetailStatus({
    environmentId,
    resource: activeResource,
    detailQuery,
    isOnline: props.isOnline ?? (typeof navigator !== "undefined" ? navigator.onLine : true),
  });
  const detail = resolved.detail;
  const targetKey = issueTargetKey(environmentId, activeResource);
  const writesDisabled =
    !connected ||
    detailQuery.isPending ||
    updatingState ||
    submittingComment ||
    fieldMutation.pending;

  const activeOlderComments =
    olderCommentsState?.targetKey === targetKey &&
    olderCommentsState.detailReadAt === detailQuery.dataUpdatedAt
      ? olderCommentsState
      : null;
  const allComments: ReadonlyArray<IssueComment> = detail
    ? [
        ...(activeOlderComments?.comments ?? []),
        ...detail.comments.filter(
          (comment) =>
            !(activeOlderComments?.comments ?? []).some((older) => older.id === comment.id),
        ),
      ]
    : [];
  const nextCommentsCursor = activeOlderComments
    ? activeOlderComments.nextCursor
    : (detail?.commentsCursor ?? null);

  const handleReferenceInChat = () => {
    const active = interactionStore.getActiveTarget();
    if (!active) return;
    interactionStore.setDraftSelection(active.conversationId, {
      resource: activeResource,
      label: detail
        ? `${detail.displayKey} · ${detail.title}`
        : `${activeResource.key} (${activeResource.scope})`,
      excerpt: detail?.title ?? "",
    });
  };

  const handleOpenExternal = () => {
    if (!detail?.url) return;
    if (props.onOpenExternal) {
      props.onOpenExternal(detail.url);
      return;
    }
    openExternalUrl(detail.url);
  };

  const handleChangeState = async (stateName: string) => {
    if (!detail || environmentId === null || !canChangeState || writesDisabled) return;
    setUpdatingState(true);
    setActionError(null);
    return withUiCleanup(
      async () => {
        const result = await setStateCmd({
          environmentId,
          input: { ...detailRef, state: stateName },
        });
        if (AsyncResult.isSuccess(result)) {
          detailQuery.refresh();
          setOlderCommentsState(null);
        } else {
          setActionError(extractIssueFailure(result, gt("Could not update issue state.")));
        }
      },
      () => {
        setUpdatingState(false);
      },
    );
  };

  const handleSubmitComment = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = commentText.trim();
    if (!trimmed || !detail || environmentId === null || !canComment || writesDisabled) return;
    setSubmittingComment(true);
    setActionError(null);
    return withUiCleanup(
      async () => {
        const result = await commentCmd({
          environmentId,
          input: { ...detailRef, body: trimmed },
        });
        if (AsyncResult.isSuccess(result)) {
          setCommentText("");
          detailQuery.refresh();
          setOlderCommentsState(null);
        } else {
          setActionError(extractIssueFailure(result, gt("Could not post comment.")));
        }
      },
      () => {
        setSubmittingComment(false);
      },
    );
  };

  const handleLoadOlderComments = async () => {
    if (!nextCommentsCursor || environmentId === null || loadingOlderComments) return;
    setLoadingOlderComments(true);
    setActionError(null);
    return withUiCleanup(
      async () => {
        const result = await commentsPageCmd({
          environmentId,
          input: { ...detailRef, cursor: nextCommentsCursor },
        });
        if (AsyncResult.isSuccess(result)) {
          const previous = activeOlderComments?.comments ?? [];
          const existingIds = new Set(previous.map((comment) => comment.id));
          const merged = [
            ...result.value.comments.filter((comment) => !existingIds.has(comment.id)),
            ...previous,
          ];
          setOlderCommentsState({
            targetKey,
            detailReadAt: detailQuery.dataUpdatedAt,
            comments: merged,
            nextCursor: result.value.nextCursor,
          });
        } else {
          setActionError(extractIssueFailure(result, gt("Could not load older comments.")));
        }
      },
      () => {
        setLoadingOlderComments(false);
      },
    );
  };

  const canChangeState = Boolean(
    canWrite &&
    detail &&
    detail.writable &&
    detail.viewerPermissions.setState &&
    detail.states.length > 1,
  );
  const canComment = Boolean(
    canWrite &&
    detail &&
    detail.writable &&
    detail.capabilities.comment &&
    detail.viewerPermissions.comment,
  );
  const canReact = canWrite && detail?.writable === true && detail.capabilities.reactions;
  const toggleReaction = (content: IssueReactionContent, reacted: boolean, subjectId?: string) => {
    if (!canReact || writesDisabled || environmentId === null) return;
    void fieldMutation.run(() =>
      reactCmd({
        environmentId,
        input: {
          ...detailRef,
          content,
          reacted,
          ...(subjectId === undefined ? {} : { subjectId }),
        },
      }),
    );
  };

  return (
    <TooltipProvider>
      <section
        ref={attachTheme}
        data-slot="secondary-resource-view"
        data-resource-kind="issue"
        data-issue-status={resolved.status}
        data-visible={props.visible ? "true" : "false"}
        aria-label={gt("Issue {key}", { key: detail?.displayKey ?? activeResource.key })}
      >
        <header data-slot="pr-toolbar">
          <div data-slot="pr-toolbar-identity">
            <Button
              size="micro"
              variant="ghost"
              onClick={() =>
                setBrowseState({
                  sourceKey: incomingKey,
                  mode: "list",
                  selectedResource: activeResource,
                })
              }
              aria-label={gt("All issues")}
              title={gt("All issues")}
            >
              <CaretLeft size={13} aria-hidden="true" />
              <span data-slot="sc-back-label">
                <T>All issues</T>
              </span>
            </Button>
            <Bug size={15} aria-hidden="true" data-slot="pr-toolbar-icon" />
            <span data-slot="pr-toolbar-number">{detail?.displayKey ?? activeResource.key}</span>
            {detail ? (
              canChangeState ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        data-slot="pr-state-pill"
                        data-pr-state={detail.state.category === "closed" ? "closed" : "open"}
                        disabled={writesDisabled}
                        aria-label={gt("Change issue state")}
                      />
                    }
                  >
                    <span>{detail.state.name}</span>
                    <CaretDown size={10} aria-hidden="true" />
                  </MenuTrigger>
                  <MenuPopup align="start" sideOffset={4}>
                    {detail.states.map((stateOption) => (
                      <MenuItem
                        key={stateOption.name}
                        disabled={writesDisabled || stateOption.name === detail.state.name}
                        onClick={() => void handleChangeState(stateOption.name)}
                      >
                        <span className="flex-1">{stateOption.name}</span>
                        {stateOption.name === detail.state.name ? (
                          <Check size={13} aria-hidden="true" />
                        ) : null}
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
              ) : (
                <span
                  data-slot="pr-state-pill"
                  data-pr-state={detail.state.category === "closed" ? "closed" : "open"}
                >
                  {detail.state.name}
                </span>
              )
            ) : null}
            <Badge variant="secondary" size="sm">
              {activeResource.tracker}
            </Badge>
          </div>

          <div data-slot="secondary-resource-actions">
            {!hasPullRequestsTab && (
              <Button size="micro" variant="ghost" onClick={handleSwitchToPullRequests}>
                <GitPullRequest size={13} aria-hidden="true" />
                <T>PRs</T>
              </Button>
            )}

            <Button size="micro" variant="ghost" onClick={handleReferenceInChat}>
              <ChatCircle size={13} aria-hidden="true" />
              <T>Reference in chat</T>
            </Button>

            {detail?.url ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt("Open external link")}
                      onClick={handleOpenExternal}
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

            {environmentId !== null ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt("Refresh issue")}
                      disabled={detailQuery.isPending}
                      onClick={detailQuery.refresh}
                    />
                  }
                >
                  <RefreshIcon size="sm" refreshing={detailQuery.isPending} />
                </TooltipTrigger>
                <TooltipPopup side="bottom" sideOffset={4}>
                  <T>Refresh</T>
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
        </header>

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

        {resolved.status === "loading" ? (
          <div data-slot="pr-skeleton" aria-busy="true" aria-label={gt("Loading issue")}>
            <span data-slot="pr-skeleton-line" data-size="title" />
            <span data-slot="pr-skeleton-line" data-size="meta" />
            <span data-slot="pr-skeleton-line" data-size="wide" />
            <span data-slot="pr-skeleton-line" data-size="medium" />
          </div>
        ) : detail !== null ? (
          <div data-slot="pr-scroll">
            <div data-slot="pr-header">
              <h2 data-slot="pr-title">{detail.title}</h2>
              <div data-slot="pr-meta-row">
                {detail.author ? (
                  <span data-slot="pr-author">{detail.author.name ?? detail.author.login}</span>
                ) : null}
                <span>{detail.scope}</span>
                <time dateTime={detail.updatedAt} className="tabular-nums">
                  {formatIssueTime(detail.updatedAt, locale)}
                </time>
                {detail.assignees.length > 0 ? (
                  <span>
                    {gt("Assigned: {names}", {
                      names: detail.assignees
                        .map((assignee) => assignee.name ?? assignee.login)
                        .join(", "),
                    })}
                  </span>
                ) : null}
              </div>
              {detail.labels.length > 0 ? (
                <div data-slot="issue-labels-row">
                  {detail.labels.map((label) => (
                    <Badge key={label.name} variant="secondary" size="sm">
                      {label.name}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>

            {detail.body.trim().length > 0 ? (
              <div data-slot="pr-description">
                <ChatMarkdown
                  text={detail.body}
                  cwd={undefined}
                  theme={resolvedTheme}
                  parseRawHtml={false}
                  lineBreaks
                  headingLevelOffset={2}
                />
              </div>
            ) : null}

            {fieldMutation.error && (
              <p data-slot="sc-action-error" role="alert">
                {fieldMutation.error}
              </p>
            )}
            {useLiveDetail && environmentId !== null && (
              <>
                <IssueEditing
                  key={targetKey}
                  detail={detail}
                  reference={detailRef}
                  environmentId={environmentId}
                  canWrite={canWrite}
                  disabled={writesDisabled}
                  mutate={fieldMutation.run}
                />
                <IssueRelationships
                  key={targetKey}
                  environmentId={environmentId}
                  reference={{
                    tracker: detail.tracker,
                    host: detail.host,
                    scope: detail.scope,
                    key: detail.key,
                  }}
                  spaceStore={spaceStore}
                />
              </>
            )}
            {detail.capabilities.reactions && detail.reactions !== undefined && (
              <WorkbenchReactions
                reactions={detail.reactions}
                disabled={writesDisabled}
                onToggle={canReact ? toggleReaction : undefined}
              />
            )}

            {detail.linkedPullRequests.length > 0 ? (
              <section data-slot="issue-linked-prs" aria-label={gt("Linked pull requests")}>
                <div data-slot="pr-files-header">
                  <span data-slot="pr-files-heading">
                    <T>Linked pull requests</T>
                  </span>
                </div>
                <div data-slot="pr-files-list" role="list">
                  {detail.linkedPullRequests.map((pr) => (
                    <button
                      key={`${pr.repository}#${pr.number}`}
                      type="button"
                      role="listitem"
                      data-slot="issue-linked-pr-row"
                      onClick={() =>
                        spaceStore.openResourceInTemporaryLayer({
                          kind: "pr",
                          projectId: detail.projectId,
                          repository: pr.repository,
                          number: pr.number,
                          host: detail.host,
                        })
                      }
                    >
                      {pr.state === "merged" ? (
                        <GitMerge size={13} aria-hidden="true" />
                      ) : (
                        <GitPullRequest size={13} aria-hidden="true" />
                      )}
                      <span data-slot="sc-list-key">#{pr.number}</span>
                      <span data-slot="sc-list-title">{pr.title}</span>
                      {pr.closesIssue ? (
                        <Badge variant="secondary" size="sm">
                          <T>Closes on merge</T>
                        </Badge>
                      ) : null}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            <section data-slot="issue-comments" aria-label={gt("Comments")}>
              <div data-slot="pr-files-header">
                <span data-slot="pr-files-heading">
                  {gt("{count, plural, one {# comment} other {# comments}}", {
                    count: Math.max(detail.commentCount, allComments.length),
                  })}
                </span>
                {nextCommentsCursor ? (
                  <Button
                    size="micro"
                    variant="ghost"
                    disabled={loadingOlderComments}
                    onClick={() => void handleLoadOlderComments()}
                  >
                    {loadingOlderComments ? <T>Loading…</T> : <T>Load older comments</T>}
                  </Button>
                ) : null}
              </div>

              {allComments.length > 0 ? (
                <div data-slot="issue-comments-list" role="list">
                  {allComments.map((comment) => (
                    <article key={comment.id} data-slot="issue-comment-card" role="listitem">
                      <header data-slot="issue-comment-header">
                        <span data-slot="pr-author">
                          {comment.author?.name ?? comment.author?.login ?? gt("Unknown")}
                        </span>
                        <time dateTime={comment.createdAt} className="tabular-nums">
                          {formatIssueTime(comment.createdAt, locale)}
                        </time>
                      </header>
                      <div data-slot="issue-comment-body">
                        <ChatMarkdown
                          text={comment.body}
                          cwd={undefined}
                          theme={resolvedTheme}
                          parseRawHtml={false}
                          lineBreaks
                          headingLevelOffset={3}
                        />
                      </div>
                      {detail.capabilities.reactions && comment.reactions !== undefined && (
                        <WorkbenchReactions
                          reactions={comment.reactions}
                          disabled={writesDisabled}
                          {...(detail.tracker === "azure-devops"
                            ? {
                                available: [
                                  "thumbs-up",
                                  "thumbs-down",
                                  "laugh",
                                  "hooray",
                                  "confused",
                                  "heart",
                                ] as const,
                              }
                            : {})}
                          onToggle={
                            canReact
                              ? (content, reacted) => toggleReaction(content, reacted, comment.id)
                              : undefined
                          }
                        />
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <p data-slot="pr-files-empty">
                  <T>No comments yet.</T>
                </p>
              )}

              {canComment ? (
                <form
                  data-slot="issue-comment-composer"
                  onSubmit={(event) => void handleSubmitComment(event)}
                >
                  <textarea
                    data-slot="issue-composer-textarea"
                    rows={3}
                    value={commentText}
                    onChange={(event) => setCommentText(event.currentTarget.value)}
                    placeholder={gt("Write a comment…")}
                    aria-label={gt("Add comment")}
                    disabled={writesDisabled}
                  />
                  <div data-slot="issue-create-actions">
                    <Button
                      type="submit"
                      size="xs"
                      disabled={writesDisabled || commentText.trim().length === 0}
                    >
                      {submittingComment ? <T>Posting…</T> : <T>Comment</T>}
                    </Button>
                  </div>
                </form>
              ) : null}
            </section>
          </div>
        ) : (
          <div
            data-slot="pr-state-panel"
            data-issue-state-kind={resolved.status}
            role={
              resolved.status === "error" || resolved.status === "unauthorized" ? "alert" : "status"
            }
          >
            <span
              data-slot="pr-state-icon"
              data-tone={
                resolved.status === "error"
                  ? "error"
                  : resolved.status === "unauthorized"
                    ? "warning"
                    : "muted"
              }
            >
              {resolved.status === "unauthorized" ? (
                <Lock size={22} weight="light" aria-hidden="true" />
              ) : resolved.status === "offline" ? (
                <Cloud size={22} weight="light" aria-hidden="true" />
              ) : resolved.status === "error" ? (
                <WarningCircle size={22} weight="light" aria-hidden="true" />
              ) : (
                <Bug size={22} weight="light" aria-hidden="true" />
              )}
            </span>
            <p data-slot="pr-state-title">
              {resolved.status === "not_found" ? (
                <T>Issue not found</T>
              ) : resolved.status === "unauthorized" ? (
                <T>Authentication required</T>
              ) : resolved.status === "offline" ? (
                <T>Connection unavailable</T>
              ) : (
                <T>Unable to load issue</T>
              )}
            </p>
            <p data-slot="pr-state-desc">
              {resolved.errorMessage ??
                (resolved.status === "offline"
                  ? gt("Reconnect to the environment to load this issue.")
                  : gt("The issue details could not be loaded."))}
            </p>
            {environmentId !== null ? (
              <div data-slot="pr-state-actions">
                <Button size="xs" variant="secondary" onClick={detailQuery.refresh}>
                  <T>Retry</T>
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </TooltipProvider>
  );
}

/** Mounted resource view for `ResourceRef` kind `"issue"`. Default export only. */
export default function IssueResourceView(props: ViewProps<"issue">) {
  return <ConnectedIssueView {...props} />;
}
