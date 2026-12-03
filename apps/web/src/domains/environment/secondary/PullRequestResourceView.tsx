import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  PullRequestChecks,
  PullRequestDetail,
  PullRequestDiffResult,
  PullRequestRef,
} from "@exodus/contracts/workspace";
import { useGT, useMessages } from "gt-react";

import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { readLocalApi } from "~/host/localApi";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";
import { pullRequestEnvironment } from "~/state/sourceControl";
import { PullRequestReadOnlyView } from "./PullRequestReadOnlyView";
import {
  pullRequestTargetKey,
  resolveCurrentPullRequestDetail,
  resolvePullRequestReadOnlyModel,
  type PullRequestReadOnlyModel,
} from "./pullRequestModel";

export {
  PullRequestReadOnlyView,
  type PullRequestReadOnlyViewProps,
} from "./PullRequestReadOnlyView";
export {
  classifyPullRequestError,
  mapPullRequestDiffFiles,
  pullRequestTargetKey,
  resolvePullRequestReadOnlyModel,
  summarizePullRequestChecks,
  type PullRequestChangedFileStatus,
  type PullRequestCheckTone,
  type PullRequestReadOnlyChangedFile,
  type PullRequestReadOnlyCheckItem,
  type PullRequestReadOnlyChecksSummary,
  type PullRequestReadOnlyDetail,
  type PullRequestReadOnlyModel,
  type PullRequestReadOnlyStatus,
} from "./pullRequestModel";

export interface PullRequestReadOnlyQueryOverride {
  readonly detail: EnvironmentQueryView<PullRequestDetail, unknown>;
  readonly checks: EnvironmentQueryView<PullRequestChecks | null, unknown>;
  readonly diff: EnvironmentQueryView<PullRequestDiffResult, unknown>;
}

export interface ConnectedPullRequestViewProps extends ViewProps<"pr"> {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly interactionStore?:
    | Pick<InteractionTargetStore, "getActiveTarget" | "setDraftSelection">
    | undefined;
  readonly spaceStore?: Pick<SpaceStore, "openResourceInTemporaryLayer"> | undefined;
  readonly onOpenExternal?: ((url: string) => void) | undefined;
  readonly queries?: PullRequestReadOnlyQueryOverride | undefined;
  readonly isOnline?: boolean | undefined;
}

function openExternalUrl(url: string): void {
  const localApi = readLocalApi();
  if (localApi) {
    void localApi.shell.openExternal(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function resolvePartialNote(
  issues: PullRequestReadOnlyModel["partialIssues"],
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

export function ConnectedPullRequestView(props: ConnectedPullRequestViewProps) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const environmentId =
    props.environmentId !== undefined ? props.environmentId : primaryEnvironmentId;
  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const spaceStore = props.spaceStore ?? defaultSpaceStore;
  const useLiveQueries = props.queries === undefined && environmentId !== null;

  const queryInput: PullRequestRef = {
    projectId: props.resource.projectId,
    ...(props.resource.host !== undefined ? { host: props.resource.host } : {}),
    repository: props.resource.repository,
    number: props.resource.number,
  };

  const liveDetailQuery = useEnvironmentQuery(
    useLiveQueries
      ? pullRequestEnvironment.detail({
          environmentId,
          input: queryInput,
        })
      : null,
    resolveMessages,
  );

  const hasCurrentDetail =
    resolveCurrentPullRequestDetail(liveDetailQuery, props.resource) !== null;

  const liveChecksQuery = useEnvironmentQuery(
    useLiveQueries && hasCurrentDetail
      ? pullRequestEnvironment.checks({
          environmentId,
          input: queryInput,
        })
      : null,
    resolveMessages,
  );

  const liveDiffQuery = useEnvironmentQuery(
    useLiveQueries && hasCurrentDetail
      ? pullRequestEnvironment.diff({
          environmentId,
          input: queryInput,
        })
      : null,
    resolveMessages,
  );

  const detailQuery = props.queries?.detail ?? liveDetailQuery;
  const checksQuery = props.queries?.checks ?? liveChecksQuery;
  const diffQuery = props.queries?.diff ?? liveDiffQuery;

  const model = resolvePullRequestReadOnlyModel({
    environmentId,
    resource: props.resource,
    detailQuery,
    checksQuery,
    diffQuery,
    isOnline: props.isOnline ?? (typeof navigator !== "undefined" ? navigator.onLine : true),
  });

  const targetKey = pullRequestTargetKey(environmentId, props.resource);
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
      resource: props.resource,
      label: gt("PR #{number} ({repository})", {
        number: props.resource.number,
        repository: props.resource.repository,
      }),
      excerpt: "",
    });
  };

  const handleOpenFile = (path: string) => {
    spaceStore.openResourceInTemporaryLayer({
      kind: "file",
      projectId: props.resource.projectId,
      path,
    });
  };

  const externalUrl = model.detail?.url ?? null;
  const handleOpenExternal =
    externalUrl !== null
      ? () => {
          if (props.onOpenExternal) {
            props.onOpenExternal(externalUrl);
            return;
          }
          openExternalUrl(externalUrl);
        }
      : undefined;

  return (
    <PullRequestReadOnlyView
      key={targetKey}
      resource={props.resource}
      visible={props.visible}
      status={model.status}
      detail={model.detail}
      checks={model.checks}
      partialNote={partialNote}
      errorMessage={model.errorMessage}
      isRefreshing={model.isRefreshing}
      filesLoading={filesLoading}
      onRetry={canRetry ? handleRetry : undefined}
      onRefresh={environmentId !== null ? handleRefresh : undefined}
      onOpenExternal={handleOpenExternal}
      onOpenFile={handleOpenFile}
      onReferenceInChat={handleReferenceInChat}
    />
  );
}

/** Mounted resource view for `ResourceRef` kind `"pr"`. Default export only. */
export default function PullRequestResourceView(props: ViewProps<"pr">) {
  return <ConnectedPullRequestView {...props} />;
}
