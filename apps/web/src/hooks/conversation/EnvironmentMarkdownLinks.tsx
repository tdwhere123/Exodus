import { AuthOrchestrationOperateScope, AuthPreviewOperateScope } from "@exodus/contracts/access";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { resolveLinkedThreadOpen } from "@exodus/client-runtime/host/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@exodus/client-runtime/transport/rpc";
import {
  resolveIssueLinkTarget,
  resolvePullRequestPreviewTarget,
} from "@exodus/client-runtime/workspace/source-control";
import { parsePullRequestAnchor } from "@exodus/shared/pullRequestAnchor";
import {
  formatHostedThreadLink,
  guessThreadLinkRef,
  threadLinkCandidates,
  type ThreadLink,
} from "@exodus/shared/threadLinks";
import { unknownThreadLinkLabel } from "@exodus/shared/threadLinksCopy";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { MessagesSquareIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import {
  BrowserPreviewUnavailableError,
  isBrowserSettingsReadError,
  openUrlInPreview,
} from "~/browser/openFileInPreview";
import { resolveLinkTarget } from "~/browser/browserLinkTarget";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { useOpenLink } from "~/browser/useOpenLink";
import { recordVisitForThread } from "~/browserHistoryStore";
import { ContextChip, ContextChipLabel } from "~/components/ContextChip";
import { ThreadContextChip } from "~/components/ThreadContextChip";
import {
  resolveExternalWebLinkHref,
  showExternalLinkContextMenu,
} from "~/components/chat/externalLinkContextMenu";
import { UnresolvedChip } from "~/components/contextChipParts";
import { IssueLinkPreview, IssueLinkPreviewFallback } from "~/components/issue/IssueLinkPreview";
import { PullRequestLinkPreview } from "~/components/pullRequest/PullRequestLinkPreview";
import { SharedTooltipTrigger } from "~/domains/conversation/markdown/sharedTooltip";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { reportMarkdownActionFailure } from "~/domains/conversation/markdown/pipeline/markdownActionFailure";
import type { MarkdownExternalAnchorBridgeProps } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { configuredHostedAppUrl } from "~/hostedPairing";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { usePullRequestLinking } from "~/hooks/usePullRequestLinking";
import { useClientSettings } from "~/hooks/useSettings";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { useOpenIssueLink } from "~/lib/openIssueLink";
import { useOpenChangeRequestLink, usePullRequestPreviewTarget } from "~/lib/openPullRequestLink";
import { openLinkedThreadRead } from "~/lib/sideChatPane";
import { readLocalApi } from "~/localApi";
import { readThreadShell, useProjects, useThreadRefs, useThreadShell } from "~/state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "~/state/environments";
import { issueTrackerEnvironment } from "~/state/issueTrackers";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

export function EnvironmentMarkdownExternalAnchor(props: MarkdownExternalAnchorBridgeProps) {
  const gt = useGT();
  const {
    href,
    pullRequestAutolink,
    environmentId,
    threadRef,
    pullRequestPanelRef,
    hasIssueTriggerHint,
    renderAnchor,
  } = props;
  const openChangeRequestLink = useOpenChangeRequestLink(threadRef, pullRequestPanelRef);
  const openIssueLink = useOpenIssueLink(threadRef, pullRequestPanelRef);
  const openDeferredMarkdownLink = useOpenLink(threadRef);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const linkTargetPreference = useClientSettings((settings) => settings.browserLinkTarget);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const pullRequestLinking = usePullRequestLinking(threadRef?.environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const pullRequestsEnabled = serverConfig?.environment.capabilities.pullRequests === true;
  const issuesEnabled = serverConfig?.environment.capabilities.issues === true;
  const projects = useProjects();
  const issueTrackers =
    useEnvironmentQuery(
      issuesEnabled && environmentId !== null && hasIssueTriggerHint
        ? issueTrackerEnvironment.connections({ environmentId, input: {} })
        : null,
    ).data ?? undefined;

  const canOpenInPreview =
    canOperatePreview && Boolean(threadRef && isPreviewAvailableFor(threadRef.environmentId));
  const issueProjects =
    environmentId === null
      ? []
      : projects.filter((project) => project.environmentId === environmentId);

  const openExternal = async (targetHref: string) => {
    const api = readLocalApi();
    if (!api) throw new Error(gt("External links are unavailable in this runtime."));
    await api.shell.openExternal(targetHref);
  };

  const openExternalLinkInPreview = async (targetUrl: string) => {
    if (!threadRef || !canOpenInPreview) {
      return AsyncResult.failure<void, BrowserPreviewUnavailableError>(
        Cause.fail(
          new BrowserPreviewUnavailableError({
            message: gt("Preview access is unavailable for this client."),
          }),
        ),
      );
    }
    const result = await openUrlInPreview({ threadRef, url: targetUrl, openPreview });
    if (result._tag === "Success") {
      recordVisitForThread(threadRef, targetUrl);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      if (isBrowserSettingsReadError(error)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Unable to open link in browser"),
            description: error.message,
          }),
        );
      }
    }
    return result;
  };

  const resolveThreadPullRequest = (
    targetHref: string,
  ): { readonly state: "linked" | "unlinked"; readonly url: string } | null => {
    if (
      threadRef === undefined ||
      readThreadShell(threadRef) === null ||
      !pullRequestLinking.canLink(targetHref)
    ) {
      return null;
    }
    const externalUrl = resolveExternalWebLinkHref(targetHref);
    if (externalUrl === null) return null;
    return pullRequestLinking.isLinked(readThreadShell(threadRef), externalUrl)
      ? { url: externalUrl, state: "linked" as const }
      : { url: externalUrl, state: "unlinked" as const };
  };

  const handleLinkClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      openChangeRequestLink(event, href, undefined, environmentId ?? undefined) ||
      openIssueLink(event, href, environmentId ?? undefined, issueTrackers)
    ) {
      return;
    }
    const target = resolveLinkTarget({
      url: href,
      event,
      preference: linkTargetPreference,
      canOpenInApp: canOpenInPreview,
    });
    if (target === "app" && threadRef) {
      event.preventDefault();
      event.stopPropagation();
      void openExternalLinkInPreview(href).then((result) => {
        if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
        const failure = squashAtomCommandFailure(result);
        reportMarkdownActionFailure(
          { operation: "open-link-in-preview", target: href },
          result.cause,
        );
        if (isBrowserSettingsReadError(failure)) return;
        void openExternal(href).catch((fallbackError) => {
          reportMarkdownActionFailure(
            { operation: "open-external-link", target: href },
            fallbackError,
          );
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Unable to open link"),
              description:
                fallbackError instanceof Error ? fallbackError.message : gt("An error occurred."),
            }),
          );
        });
      });
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void openDeferredMarkdownLink(href).catch((error) => {
      reportMarkdownActionFailure({ operation: "open-external-link", target: href }, error);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Unable to open link"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        }),
      );
    });
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    const api = readLocalApi();
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    const position =
      event.clientX === 0 && event.clientY === 0
        ? { x: bounds.left, y: bounds.bottom }
        : { x: event.clientX, y: event.clientY };
    const source = contextMenuSourceOf(event.nativeEvent);
    const threadPr = resolveThreadPullRequest(href);
    void showExternalLinkContextMenu({
      href,
      position,
      canOpenInPreview,
      ...(threadPr
        ? {
            threadLinkAction:
              threadPr.state === "linked"
                ? ("unlink-from-thread" as const)
                : ("link-to-thread" as const),
          }
        : {}),
      showContextMenu: (items, pos) => api.contextMenu.show(items, pos, source),
      openInPreview: async (url) => {
        const result = await openExternalLinkInPreview(url);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const failure = squashAtomCommandFailure(result);
          reportMarkdownActionFailure(
            { operation: "open-link-in-preview", target: url },
            result.cause,
          );
          if (!isBrowserSettingsReadError(failure)) throw failure;
        }
      },
      openExternal,
      copyLink: (url) => writeTextToClipboard(url),
      ...(threadRef && threadPr
        ? {
            updateThreadLink: async (url: string, linkToThread: boolean) => {
              if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) {
                return;
              }
              await pullRequestLinking.changeLink(threadRef, url, linkToThread);
            },
          }
        : {}),
      reportFailure: (operation, cause) => {
        reportMarkdownActionFailure({ operation, target: href }, cause);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Action failed"),
            description: cause instanceof Error ? cause.message : gt("An error occurred."),
          }),
        );
      },
    });
  };

  const link = renderAnchor({ onClick: handleLinkClick, onContextMenu: handleContextMenu });
  const pullRequestAnchor = parsePullRequestAnchor(href);
  const pullRequestCandidateUrl = pullRequestAutolink ? "" : href;
  const pullRequestPreviewTarget = usePullRequestPreviewTarget(
    environmentId,
    pullRequestCandidateUrl,
  );
  const issueTarget =
    issuesEnabled && environmentId !== null
      ? resolveIssueLinkTarget({
          url: href,
          projects: issueProjects,
          trackers: issueTrackers,
        })
      : null;
  const prPreviewTarget =
    pullRequestPreviewTarget ??
    (pullRequestsEnabled && environmentId !== null
      ? resolvePullRequestPreviewTarget({
          environmentId,
          projects,
          pullRequestsEnabled,
          url: pullRequestCandidateUrl,
        })
      : null);
  const issuePreviewTarget =
    issueTarget === null || environmentId === null
      ? null
      : { environmentId, input: issueTarget.ref };

  if (pullRequestAutolink || pullRequestAnchor?.kind === "code") {
    return <SharedTooltipTrigger render={link} label={href} />;
  }
  if (prPreviewTarget !== null) {
    return (
      <PullRequestLinkPreview
        link={link}
        originalUrl={href}
        target={prPreviewTarget}
        fallback={
          issuePreviewTarget === null ? undefined : (
            <IssueLinkPreviewFallback originalUrl={href} target={issuePreviewTarget} />
          )
        }
      />
    );
  }
  if (issuePreviewTarget !== null) {
    return <IssueLinkPreview link={link} originalUrl={href} target={issuePreviewTarget} />;
  }
  return <SharedTooltipTrigger render={link} label={href} />;
}

export function EnvironmentMarkdownThreadLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly link: ThreadLink;
  readonly label: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const panelRef = props.threadRef ?? null;
  const candidates = threadLinkCandidates(props.link, props.environmentId);
  const writtenRef = candidates[0]!;
  const written = useThreadShell(writtenRef);
  const saved = useEnvironmentIdentities().some(
    (environment) => environment.environmentId === writtenRef.environmentId,
  );
  const connected = useConnectedEnvironmentIds().includes(writtenRef.environmentId);
  const linkedLabel = useLinkedEnvironments(
    connected || writtenRef.environmentId === props.environmentId ? null : props.environmentId,
  ).get(writtenRef.environmentId);
  const linked =
    resolveLinkedThreadOpen({
      environmentId: writtenRef.environmentId,
      viaEnvironmentId: props.environmentId,
      own: saved ? { connected } : undefined,
      linked: linkedLabel !== undefined,
    }) === "linked";
  const reachable = saved && !linked;
  const lookup = useEnvironmentQuery(
    written === null && reachable
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId: writtenRef.environmentId,
          input: { threadIds: candidates.map((ref) => ref.threadId) },
        })
      : null,
  );
  const settled = lookup.isSuccess && !lookup.isPending;
  const target =
    written !== null
      ? { ref: writtenRef, metadata: written }
      : (candidates.flatMap((ref) => {
          const metadata = lookup.data?.[ref.threadId];
          return metadata ? [{ ref, metadata }] : [];
        })[0] ?? null);
  const missing = target === null && (settled || !reachable);
  const guess = missing && props.link.environmentId === null;
  const refs = useThreadRefs(guess);
  const remoteRef = guess
    ? guessThreadLinkRef(
        props.link,
        refs.filter((ref) => ref.environmentId !== writtenRef.environmentId),
      )
    : null;
  const remote = useThreadShell(remoteRef);
  const resolved = target ?? (remoteRef && remote ? { ref: remoteRef, metadata: remote } : null);

  if (linked && linkedLabel !== undefined) {
    const knownTitle = props.label ?? written?.title ?? null;
    const title = knownTitle ?? gt("Thread on {label}", { label: linkedLabel });
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <ContextChip
              kind="thread"
              render={
                <button
                  type="button"
                  {...trigger((intent) => {
                    if (panelRef === null) return;
                    openLinkedThreadRead({
                      panelRef,
                      target: {
                        environmentId: writtenRef.environmentId,
                        viaEnvironmentId: props.environmentId,
                        threadId: writtenRef.threadId,
                        label: linkedLabel,
                        title: knownTitle,
                      },
                      intent,
                      navigate,
                    });
                  })}
                />
              }
              aria-label={title}
            >
              <MessagesSquareIcon />
              <ContextChipLabel>{title}</ContextChipLabel>
            </ContextChip>
          }
        />
        <TooltipPopup side="top" className="max-w-xs whitespace-pre-wrap">
          {gt("Open in {label}", { label: linkedLabel })}
        </TooltipPopup>
      </Tooltip>
    );
  }

  if (resolved) {
    const copyMarkdown = formatHostedThreadLink(
      resolved.ref,
      props.label ?? resolved.metadata.title.trim(),
      configuredHostedAppUrl(),
    );
    return (
      <ThreadContextChip
        record={{
          environmentId: resolved.ref.environmentId,
          threadId: resolved.ref.threadId,
          title: resolved.metadata.title,
        }}
        projectId={resolved.metadata.projectId}
        copyMarkdown={copyMarkdown}
      />
    );
  }

  if (missing) {
    return (
      <UnresolvedChip
        label={props.label ?? unknownThreadLinkLabel(props.link, props.environmentId, messages)}
        tooltip={gt("This conversation is unavailable.")}
      />
    );
  }

  return (
    <ContextChip
      kind="thread"
      state="unresolved"
      render={<span />}
      aria-label={props.label ?? gt("Loading conversation")}
    >
      <MessagesSquareIcon />
      <ContextChipLabel>{props.label ?? gt("Thread")}</ContextChipLabel>
    </ContextChip>
  );
}
