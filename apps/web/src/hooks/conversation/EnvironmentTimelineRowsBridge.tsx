import { toastManager } from "~/components/ui/toast";
import type { ProposedPlanCardProps } from "~/domains/conversation/rows/ProposedPlanCard";
import type {
  EnvironmentId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ProjectedTurnItem } from "@exodus/contracts/execution";
import { hasFeatureFlag } from "@exodus/client-runtime/host";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import { scopeThreadRef } from "@exodus/client-runtime/protocol/identity";
import {
  resolveViewedImageAsset,
  workEntriesViewedImagePaths,
} from "@exodus/client-runtime/execution/work-log";
import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import * as Result from "effect/Result";
import { useLinkableMachines, peerLinkEnvironment } from "~/state/peerLinks";
import { mintPairingCodeOn } from "~/state/peerPairingCode";
import { useAssetUrls } from "~/assets/assetUrls";
import { accessConfig } from "~/components/auth/ConnectAgentSurface";
import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import type { ExpandedImagePreview } from "~/components/chat/ExpandedImagePreview";
import { TimelinePendingApprovalRow } from "~/components/chat/TimelinePendingApprovalRow";
import { ToolActivityIconView } from "~/components/chat/TimelineToolActivityIcon";
import { FetchedToolOutput, V2ItemInspector } from "~/components/chat/V2ItemInspector";
import { SubagentNotificationLink } from "~/components/chat/V2LifecycleRow";
import { WorktreeSetupCard } from "~/components/chat/WorktreeSetupCard";
import {
  TimelineRowActivityCtx,
  TimelineRowCtx,
  type TimelineRowActivityState,
  type TimelineRowSharedState,
} from "~/components/chat/timelineRowContext";
import { LinkAccessPicker } from "~/components/settings/LinkAccessPicker";
import { LinkAddressWarning, LinkMachineBadge } from "~/components/settings/LinkMachineSelect";
import { SecretSourceSelect } from "~/components/settings/SecretSourceInput";
import { assetMediaActionsSource } from "~/domains/conversation/markdown/blocks/ChatMarkdownMedia";
import type { ConversationImagePreview } from "~/domains/conversation/markdown/pipeline/markdownImageGallery";
import { LinkRequestCard } from "~/domains/conversation/rows/LinkRequestCard";
import { ProposedPlanCard } from "~/domains/conversation/rows/ProposedPlanCard";
import { SecretRequestCard } from "~/domains/conversation/rows/SecretRequestCard";
import {
  threadReadLabel,
  threadReadTargetId,
  threadReadTargetTitle,
} from "~/domains/conversation/rows/TimelineWorkEntryRow.logic";
import {
  ThreadReadLabel,
  WorkRowsActivityContext,
  WorkRowsHostContext,
  type WorkGroupViewedImage,
  type WorkRowsActivityState,
  type WorkRowsHostValue,
} from "~/domains/conversation/rows/workRowContext";
import { notificationChildThreadId } from "@exodus/client-runtime/execution";
import {
  linkRequestFailureMessage,
  type LinkRequestItem,
} from "@exodus/client-runtime/host/connection";
import {
  secretRequestFailureMessage,
  secretRequestSources,
  type SecretRequestItem,
  type SecretRequestSource,
} from "@exodus/client-runtime/access";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import type { WorkLogEntry } from "~/session-logic";
import { projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { useThreadShell } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";

function ConnectedThreadReadLabel(props: {
  readonly entry: WorkLogEntry;
  readonly displayLabel: string;
  readonly environmentId: EnvironmentId;
  readonly linked: boolean;
  readonly fallback: ReactNode;
}) {
  const resolve = useMessages();
  const rawThreadId = threadReadTargetId(props.entry);
  const threadId = rawThreadId === null ? null : (rawThreadId as ThreadId);
  const shell = useThreadShell(threadId ? scopeThreadRef(props.environmentId, threadId) : null);
  const title = threadReadTargetTitle(shell);
  const target = threadId && title ? { threadId, title } : null;
  const label = threadReadLabel(props.displayLabel, props.entry, target, resolve);
  if (!label) return props.fallback;
  const titleNode = props.linked ? (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId: props.environmentId, threadId: label.threadId }}
      className="min-w-0 truncate rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {label.title}
    </Link>
  ) : (
    <span className="min-w-0 truncate">{label.title}</span>
  );
  return <ThreadReadLabel status={label.status} titleNode={titleNode} />;
}

function ConnectedQuestionAttachments(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly type: string;
  }>;
}) {
  const resources = props.attachments.map((attachment) => ({
    _tag: "attachment" as const,
    attachmentId: attachment.id,
  }));
  const urls = useAssetUrls(props.environmentId, resources);
  return (
    <div className="flex flex-wrap gap-2">
      {props.attachments.map((attachment, index) => {
        const url = urls[index];
        return (
          <a
            key={attachment.id}
            href={url ?? undefined}
            target="_blank"
            rel="noreferrer"
            className="text-sm underline"
          >
            {attachment.type === "image" && url ? (
              <img
                src={url}
                alt={attachment.name}
                className="h-20 max-w-32 rounded object-contain"
              />
            ) : (
              attachment.name
            )}
          </a>
        );
      })}
    </div>
  );
}

function ConnectedViewedImagesScope(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly workspaceRoot: string | undefined;
  readonly groupedEntries: ReadonlyArray<WorkLogEntry>;
  readonly children: (viewedImages: ReadonlyArray<WorkGroupViewedImage>) => ReactNode;
}) {
  const gt = useGT();
  const fallbackName = gt("image", { $context: "fallback name of an image without alt text" });
  const { threadId } = props;
  const viewed = threadId
    ? workEntriesViewedImagePaths(props.groupedEntries).flatMap((path) => {
        const asset = resolveViewedImageAsset(path, {
          threadId,
          workspaceRoot: props.workspaceRoot,
        });
        return asset ? [{ path, asset }] : [];
      })
    : [];
  const resources = viewed.map(({ asset }) => asset.resource);
  const urls = useAssetUrls(props.environmentId, resources);
  const viewedImages: ReadonlyArray<WorkGroupViewedImage> = viewed.map(({ path, asset }, index) => {
    const url = urls[index];
    if (!url) return { path, item: null };
    const src = url + asset.srcFragment;
    const name = asset.alt.trim() || fallbackName;
    return {
      path,
      item: {
        src,
        name,
        actionsSource: assetMediaActionsSource({
          environmentId: props.environmentId,
          resource: asset.resource,
          kind: "image",
          name: asset.alt || fallbackName,
          src,
          workspaceRoot: props.workspaceRoot,
        }),
      },
    };
  });
  return props.children(viewedImages);
}

function ConnectedProposedPlanCard(props: {
  readonly planMarkdown: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly findActive?: boolean | undefined;
  readonly onNotify?: ProposedPlanCardProps["onNotify"];
}) {
  const resolve = useMessages();
  const gt = useGT();
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const canWriteFiles = useAtomValue(
    projectEnvironment.writeFile.permissionAtom(props.environmentId),
  );
  return (
    <ProposedPlanCard
      planMarkdown={props.planMarkdown}
      environmentId={props.environmentId}
      threadRef={props.threadRef}
      cwd={props.cwd}
      workspaceRoot={props.workspaceRoot}
      findActive={props.findActive}
      canWriteFiles={canWriteFiles}
      onNotify={props.onNotify ?? toastManager.add}
      onSaveToWorkspace={async ({ cwd, relativePath, contents }) => {
        const result = await writeFile({
          environmentId: props.environmentId,
          input: { cwd, relativePath, contents },
        });
        if (result._tag === "Success") {
          return { status: "saved", relativePath: result.value.relativePath };
        }
        if (isAtomCommandInterrupted(result)) {
          return { status: "interrupted" };
        }
        return {
          status: "error",
          message:
            thrownErrorMessage(squashAtomCommandFailure(result), resolve) ??
            gt("Failed to save plan."),
        };
      }}
    />
  );
}

const NO_SECRET_SOURCES: ReadonlyArray<SecretRequestSource> = [];

function ConnectedSecretRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const resolve = useMessages();
  const answer = useAtomCommand(serverEnvironment.answerSecretRequest, { reportFailure: false });
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const sources = hasFeatureFlag(config, "secretProviders")
    ? secretRequestSources(config, config?.settings.secretProviders ?? {}, resolve)
    : NO_SECRET_SOURCES;
  return (
    <SecretRequestCard
      environmentId={props.environmentId}
      item={props.item}
      visibility={props.visibility}
      sources={sources}
      onSubmitAnswer={async (input) => {
        const result = await answer({ environmentId: props.environmentId, input });
        if (result._tag === "Success") return { status: "ok" };
        if (isAtomCommandInterrupted(result)) return { status: "interrupted" };
        return {
          status: "error",
          message: secretRequestFailureMessage(squashAtomCommandFailure(result), resolve),
        };
      }}
      renderSourceSelect={(selectProps) => <SecretSourceSelect {...selectProps} />}
    />
  );
}

function ConnectedLinkRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: LinkRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const resolve = useMessages();
  const [machinesEnabled, setMachinesEnabled] = useState(false);
  const machines = useLinkableMachines(props.environmentId, machinesEnabled);
  const canAnswer = useAtomValue(
    peerLinkEnvironment.answerRequest.permissionAtom(props.environmentId),
  );
  const answer = useAtomCommand(peerLinkEnvironment.answerRequest, { reportFailure: false });
  return (
    <LinkRequestCard
      environmentId={props.environmentId}
      item={props.item}
      visibility={props.visibility}
      canAnswer={canAnswer}
      machines={machines}
      loadMachines={(open) => {
        if (open && !machinesEnabled) setMachinesEnabled(true);
        return machines;
      }}
      canMintForTarget={(targetId) => targetId !== null}
      onMintPairingCode={async (targetId, access) => {
        const result = await mintPairingCodeOn(targetId, access);
        return Result.isSuccess(result)
          ? { status: "minted", pairingCode: result.success }
          : { status: "error", message: linkRequestFailureMessage(result.failure, resolve) };
      }}
      onSubmitAnswer={async (input) => {
        const result = await answer({ environmentId: props.environmentId, input });
        if (result._tag === "Success") return { status: "ok" };
        if (isAtomCommandInterrupted(result)) return { status: "interrupted" };
        return {
          status: "error",
          message: linkRequestFailureMessage(squashAtomCommandFailure(result), resolve),
        };
      }}
      accessLabel={(access) => resolve(accessConfig[access].label)}
      renderAccessPicker={(pickerProps) => <LinkAccessPicker {...pickerProps} />}
      renderAddressWarning={({ address }) => <LinkAddressWarning address={address} />}
      renderMachineBadge={({ machine }) => <LinkMachineBadge machine={machine} />}
      renderMachineIcon={({ machine, className }) => (
        <EnvironmentMachineIcon kind={machine.machine} className={className} />
      )}
    />
  );
}

export function EnvironmentTimelineRowsBridge(props: {
  readonly sharedState: TimelineRowSharedState;
  readonly activityState?: TimelineRowActivityState | undefined;
  readonly children: ReactNode;
}) {
  const { sharedState, activityState } = props;
  const hostValue: WorkRowsHostValue = {
    timestampFormat: sharedState.timestampFormat,
    routeThreadKey: sharedState.routeThreadKey,
    threadRef: sharedState.threadRef,
    markdownCwd: sharedState.markdownCwd,
    resolvedTheme: sharedState.resolvedTheme,
    workspaceRoot: sharedState.workspaceRoot,
    skills: sharedState.skills,
    activeThreadEnvironmentId: sharedState.activeThreadEnvironmentId,
    onUseArtifactTemplate: sharedState.onUseArtifactTemplate,
    onImageExpand: (preview: ConversationImagePreview) =>
      sharedState.onImageExpand(preview as ExpandedImagePreview),
    onOpenThread: sharedState.onOpenThread,
    onToggleWorkGroup: sharedState.onToggleWorkGroup,
    onToggleWorkEntry: sharedState.onToggleWorkEntry,
    onWorkEntryContentReady: sharedState.onWorkEntryContentReady,
    retryableWorkspacePreparationRunIds: sharedState.retryableWorkspacePreparationRunIds,
    onRetryWorkspacePreparation: sharedState.onRetryWorkspacePreparation,
    onOpenWorktreeSetupTerminal: sharedState.onOpenWorktreeSetupTerminal,
    workGroupViewState: sharedState.workGroupViewState,
    pendingApprovalCount: sharedState.pendingApprovals.size,
    hasPendingApproval: (requestId: RuntimeRequestId) =>
      sharedState.pendingApprovals.has(requestId),
    renderPendingApproval: (requestId: RuntimeRequestId) => {
      const approval = sharedState.pendingApprovals.get(requestId);
      return approval ? <TimelinePendingApprovalRow approval={approval} /> : null;
    },
    renderToolActivityIcon: (iconProps) => <ToolActivityIconView {...iconProps} />,
    renderThreadReadLabel: (readProps) => <ConnectedThreadReadLabel {...readProps} />,
    renderSubagentNotification: ({ workEntry, fallback }) => {
      const item = workEntry.projectedItem?.item;
      const childThreadId =
        item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
      if (!childThreadId || item?.type !== "notification") {
        return fallback;
      }
      return (
        <SubagentNotificationLink
          parentRef={scopeThreadRef(sharedState.activeThreadEnvironmentId, item.threadId)}
          childThreadId={childThreadId}
          taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
          outcome={item.outcome}
          createdAt={workEntry.createdAt}
          timestampFormat={sharedState.timestampFormat}
          onOpenThread={sharedState.onOpenThread}
          fallback={fallback}
        />
      );
    },
    renderWorkEntryDetail: ({
      mode,
      workEntry,
      environmentId,
      cwd,
      workspaceRoot,
      onInitialOutputReady,
      onImageExpand,
    }) =>
      workEntry.projectedItem ? (
        mode === "fetched-output" ? (
          <FetchedToolOutput
            projectedItem={workEntry.projectedItem}
            environmentId={environmentId}
            onInitialOutputReady={onInitialOutputReady}
            onImageExpand={(preview) => onImageExpand(preview as ConversationImagePreview)}
            source={sharedState.turnItemSource}
          />
        ) : (
          <V2ItemInspector
            projectedItem={workEntry.projectedItem}
            environmentId={environmentId}
            cwd={cwd}
            workspaceRoot={workspaceRoot}
            onOpenToolDiff={sharedState.onOpenToolDiff}
            onInitialOutputReady={onInitialOutputReady}
            onImageExpand={(preview) => onImageExpand(preview as ConversationImagePreview)}
            source={sharedState.turnItemSource}
          />
        )
      ) : null,
    renderQuestionAttachments: (attachmentProps) => (
      <ConnectedQuestionAttachments {...attachmentProps} />
    ),
    renderWorktreeSetupCard: ({ snapshot, onOpenTerminal }) => (
      <WorktreeSetupCard
        snapshot={snapshot}
        onCancel={null}
        onWorkLocally={null}
        onOpenTerminal={onOpenTerminal}
      />
    ),
    renderViewedImagesScope: ({ groupedEntries, children: scopeChildren }) => (
      <ConnectedViewedImagesScope
        environmentId={sharedState.activeThreadEnvironmentId}
        threadId={sharedState.threadRef?.threadId ?? null}
        workspaceRoot={sharedState.workspaceRoot}
        groupedEntries={groupedEntries}
      >
        {scopeChildren}
      </ConnectedViewedImagesScope>
    ),
    renderConnectedPlanCard: (planProps) => <ConnectedProposedPlanCard {...planProps} />,
    renderConnectedSecretRequestCard: (secretProps) => (
      <ConnectedSecretRequestCard {...secretProps} />
    ),
    renderConnectedLinkRequestCard: (linkProps) => <ConnectedLinkRequestCard {...linkProps} />,
  };

  const rowActivity: WorkRowsActivityState | null = activityState
    ? {
        isWorking: activityState.isWorking,
        isCompacting: activityState.isCompacting,
        isPreparingWorktree: activityState.isPreparingWorktree,
        providerStartingLabel: activityState.providerStartingLabel,
        latestRunId: activityState.latestRunId,
        backgroundWorktreeSetup: activityState.backgroundWorktreeSetup,
        liveAnswerPreview: activityState.liveAnswerPreview,
      }
    : null;

  return (
    <WorkRowsHostContext value={hostValue}>
      <TimelineRowCtx value={sharedState}>
        {activityState && rowActivity ? (
          <WorkRowsActivityContext value={rowActivity}>
            <TimelineRowActivityCtx value={activityState}>{props.children}</TimelineRowActivityCtx>
          </WorkRowsActivityContext>
        ) : (
          props.children
        )}
      </TimelineRowCtx>
    </WorkRowsHostContext>
  );
}
