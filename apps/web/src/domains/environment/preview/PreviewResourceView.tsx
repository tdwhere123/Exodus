import { RegistryContext } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@exodus/client-runtime/protocol/identity";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type { PreviewResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { PreviewEvent, PreviewViewportSetting } from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useContext, useRef, useState, useSyncExternalStore } from "react";
import { resolveExternalServerUrl } from "~/browser/browserTargetResolver";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { PreviewContainerView, type PreviewViewAdapter } from "./PreviewContainerView";
import { PreviewStreamSurface } from "./PreviewStreamSurface";
import {
  navSummary,
  readPreviewSessionSnapshot,
  resolveCandidateThreadIds,
  type ResolvedPreviewSession,
  viewportPillLabel,
} from "./previewSessionAdapter";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { isElectron } from "~/env";
import { readLocalApi } from "~/host/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import type { ViewProps } from "~/space/viewRegistry";
import { useQuietThreadShells } from "~/state/entities";
import { useExodusDomainProjection } from "~/state/exodus";
import { previewEnvironment } from "~/state/preview";
import { refreshPreviewStreamAccess } from "~/state/previewStream";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { ArrowClockwise, ArrowSquareOut, Globe, WarningCircle } from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { Spinner } from "~/ui/layout/spinner";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import "./preview-view.css";

export type PreviewWorkspaceStatus = "loading" | "live" | "disconnected" | "unavailable" | "error";

export interface ConnectedPreviewWorkspaceProps {
  readonly resource: PreviewResourceRef;
  readonly visible: boolean;
  readonly status: PreviewWorkspaceStatus;
  readonly adapter: PreviewViewAdapter | null;
  readonly url?: string | null;
  readonly pageTitle?: string | null;
  readonly viewport?: PreviewViewportSetting | null;
  readonly isNavigating?: boolean;
  readonly errorMessage?: string | null;
  readonly canOpenExternal?: boolean;
  readonly onReload?: () => void;
  readonly onOpenExternal?: () => void;
  readonly onRetry?: () => void;
  readonly className?: string;
}

/**
 * Pure presentation wrapper around `PreviewContainerView` with calm target toolbar and explicit states.
 */
export function ConnectedPreviewWorkspace(props: ConnectedPreviewWorkspaceProps) {
  const gt = useGT();
  const targetLabel = props.url ?? props.pageTitle ?? props.resource.sessionId;
  const viewportLabel = viewportPillLabel(props.viewport, gt);
  const canReload =
    Boolean(props.onReload) && props.status !== "disconnected" && props.status !== "unavailable";
  const canOpenExternal =
    Boolean(props.onOpenExternal) && (props.canOpenExternal ?? Boolean(props.url));

  return (
    <TooltipProvider delay={180}>
      <section
        aria-label={gt("Preview workspace: {target}", { target: targetLabel })}
        data-slot="preview-resource-view"
        data-status={props.status}
        data-visible={props.visible ? "true" : "false"}
        className={props.className}
      >
        <header data-slot="preview-toolbar">
          <div data-slot="preview-toolbar-target">
            {props.status === "loading" || props.isNavigating ? (
              <Spinner size="xs" tone="muted" />
            ) : (
              <Globe data-slot="preview-toolbar-icon" size={14} aria-hidden="true" />
            )}
            <span data-slot="preview-toolbar-url" aria-label={gt("Preview address")}>
              {targetLabel}
            </span>
          </div>

          <div data-slot="preview-toolbar-meta">
            {viewportLabel && (
              <Badge variant="secondary" size="sm" data-slot="preview-viewport-pill">
                {viewportLabel}
              </Badge>
            )}
          </div>

          <div data-slot="preview-toolbar-actions">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    disabled={!canReload}
                    onClick={props.onReload}
                    aria-label={gt("Reload preview")}
                  />
                }
              >
                <ArrowClockwise />
              </TooltipTrigger>
              <TooltipPopup>
                <T>Reload preview</T>
              </TooltipPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    disabled={!canOpenExternal}
                    onClick={props.onOpenExternal}
                    aria-label={gt("Open external link")}
                  />
                }
              >
                <ArrowSquareOut />
              </TooltipTrigger>
              <TooltipPopup>
                <T>Open external link</T>
              </TooltipPopup>
            </Tooltip>
          </div>
        </header>

        <div data-slot="preview-stage">
          {props.status === "loading" && !props.adapter ? (
            <div data-slot="preview-centered-state">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Spinner size="md" />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Loading preview</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Connecting to browser preview session.</T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : props.status === "error" ? (
            <div data-slot="preview-centered-state" role="alert">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <WarningCircle />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Preview failed to load</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    {props.errorMessage ?? gt("Unable to render the preview session.")}
                  </EmptyDescription>
                </EmptyHeader>
                {props.onRetry && (
                  <Button variant="outline" size="sm" onClick={props.onRetry}>
                    <ArrowClockwise />
                    <T>Retry</T>
                  </Button>
                )}
              </Empty>
            </div>
          ) : props.status === "disconnected" ||
            props.status === "unavailable" ||
            !props.adapter ? (
            <div data-slot="preview-centered-state">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Globe />
                  </EmptyMedia>
                  <EmptyTitle>
                    {props.status === "disconnected" ? (
                      <T>Preview disconnected</T>
                    ) : (
                      <T>Preview unavailable</T>
                    )}
                  </EmptyTitle>
                  <EmptyDescription>
                    {props.errorMessage ??
                      (props.status === "disconnected"
                        ? gt("This browser preview session has closed or disconnected.")
                        : gt("No active environment or browser session is attached."))}
                  </EmptyDescription>
                </EmptyHeader>
                {props.onRetry && (
                  <Button variant="outline" size="sm" onClick={props.onRetry}>
                    <ArrowClockwise />
                    <T>Retry</T>
                  </Button>
                )}
              </Empty>
            </div>
          ) : (
            <div data-slot="preview-surface-host">
              <PreviewContainerView
                resource={props.resource}
                adapter={props.adapter}
                visible={props.visible}
              />
            </div>
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}

/** Production preview resource view registered with the Space view registry. */
export default function PreviewResourceView(props: ViewProps<"preview">) {
  const gt = useGT();
  const registry = useContext(RegistryContext) ?? appAtomRegistry;
  const environmentId = usePrimaryEnvironmentId();
  const domainProjection = useExodusDomainProjection(environmentId);
  const activeTarget = useActiveInteractionTarget();
  const quietThreadShells = useQuietThreadShells();

  const adjustPreview = useAtomCommand(previewEnvironment.adjust, {
    label: "preview reload",
    reportFailure: false,
  });

  const candidateKey =
    environmentId !== null
      ? resolveCandidateThreadIds({
          environmentId,
          domainState: domainProjection.state,
          activeConversationId: activeTarget?.conversationId ?? null,
          quietThreadShells,
        })
          .map((threadId) => scopedThreadKey({ environmentId, threadId }))
          .join("|")
      : "";

  const sessionId = props.resource.sessionId;
  const [reloadSignal, setReloadSignal] = useState(0);
  const [streamGone, setStreamGone] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const lastEventRef = useRef<{ sessionId: string; event: PreviewEvent | null }>({
    sessionId,
    event: null,
  });
  const cacheRef = useRef<ResolvedPreviewSession | null>(null);
  const queryErrorLabel = gt("Unable to query preview sessions.");

  const subscribeSession = (onStoreChange: () => void) => {
    if (environmentId === null) return () => {};
    const unsubscribes: Array<() => void> = [];
    const eventsAtom = previewEnvironment.events({ environmentId, input: {} });
    unsubscribes.push(
      registry.subscribe(eventsAtom, (result) => {
        if (AsyncResult.isSuccess(result) && result.value.tabId === sessionId) {
          lastEventRef.current = { sessionId, event: result.value };
        }
        onStoreChange();
      }),
    );

    const threadKeys = candidateKey.length > 0 ? candidateKey.split("|") : [];
    for (const key of threadKeys) {
      const ref = parseScopedThreadKey(key);
      if (!ref) continue;
      unsubscribes.push(
        registry.subscribe(
          previewEnvironment.list({
            environmentId: ref.environmentId,
            input: { threadId: ref.threadId },
          }),
          () => {
            onStoreChange();
          },
        ),
      );
    }

    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  };

  const getSessionSnapshot = () =>
    readPreviewSessionSnapshot({
      registry,
      environmentId,
      sessionId,
      candidateKey,
      queryErrorLabel,
      lastEvent: lastEventRef.current.sessionId === sessionId ? lastEventRef.current.event : null,
      cacheRef,
    });

  const current = useSyncExternalStore(subscribeSession, getSessionSnapshot, getSessionSnapshot);

  if (environmentId === null) {
    return (
      <ConnectedPreviewWorkspace
        resource={props.resource}
        visible={props.visible}
        status="unavailable"
        adapter={null}
        errorMessage={gt("Connect to an environment to open browser previews.")}
      />
    );
  }

  const snapshot = current.snapshot;
  const nav = navSummary(snapshot);
  const desktopHost =
    isElectron &&
    snapshot !== null &&
    !snapshot.headless &&
    snapshot.runtime !== "server" &&
    current.serverEpoch !== null;

  const runtimeTabId =
    desktopHost && snapshot && current.serverEpoch
      ? previewRuntimeTabId(
          { environmentId, threadId: snapshot.threadId as ThreadId },
          current.serverEpoch,
          snapshot.tabId,
        )
      : null;

  let status: PreviewWorkspaceStatus;
  if (streamError || current.error || nav.navError) {
    status = "error";
  } else if (streamGone || current.closed) {
    status = "disconnected";
  } else if (snapshot !== null) {
    status = "live";
  } else if (!current.listLoaded) {
    status = "loading";
  } else {
    status = "unavailable";
  }

  const adapter: PreviewViewAdapter | null =
    snapshot === null || status !== "live"
      ? null
      : runtimeTabId !== null
        ? {
            kind: "desktop",
            runtimeTabId,
            layoutVersion: `${snapshot.updatedAt}:${snapshot.viewport?._tag ?? "fill"}`,
          }
        : {
            kind: "stream",
            renderStream: (_resource: PreviewResourceRef, isVisible: boolean) => (
              <PreviewStreamSurface
                environmentId={environmentId}
                threadId={snapshot.threadId}
                tabId={snapshot.tabId}
                visible={isVisible}
                reloadSignal={reloadSignal}
                onGone={() => setStreamGone(true)}
                onHostSetup={(message) => setStreamError(message)}
              />
            ),
          };

  const externalUrl = nav.url ? resolveExternalServerUrl(environmentId, nav.url) : null;

  const handleReload = () => {
    if (runtimeTabId && typeof window !== "undefined") {
      void window.desktopBridge?.preview.refresh(runtimeTabId);
    } else {
      setReloadSignal((count) => count + 1);
    }
    if (snapshot) {
      void adjustPreview({
        environmentId,
        input: {
          threadId: snapshot.threadId as ThreadId,
          tabId: snapshot.tabId,
          hardReload: false,
        },
      });
    }
  };

  const handleOpenExternal = () => {
    if (!externalUrl) return;
    const localApi = readLocalApi();
    if (localApi) {
      void localApi.shell.openExternal(externalUrl);
      return;
    }
    if (typeof window !== "undefined") {
      window.open(externalUrl, "_blank", "noopener,noreferrer");
    }
  };

  const handleRetry = () => {
    setStreamError(null);
    setStreamGone(false);
    cacheRef.current = null;
    refreshPreviewStreamAccess(environmentId);
    const threadKeys = candidateKey.length > 0 ? candidateKey.split("|") : [];
    for (const key of threadKeys) {
      const ref = parseScopedThreadKey(key);
      if (!ref) continue;
      registry.refresh(
        previewEnvironment.list({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId },
        }),
      );
    }
  };

  return (
    <ConnectedPreviewWorkspace
      resource={props.resource}
      visible={props.visible}
      status={status}
      adapter={adapter}
      url={nav.url}
      pageTitle={nav.pageTitle}
      viewport={snapshot?.viewport ?? null}
      isNavigating={nav.isNavigating}
      errorMessage={streamError ?? current.error ?? nav.navError}
      canOpenExternal={externalUrl !== null}
      {...(snapshot ? { onReload: handleReload } : {})}
      {...(externalUrl ? { onOpenExternal: handleOpenExternal } : {})}
      onRetry={handleRetry}
    />
  );
}
