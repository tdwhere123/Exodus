import type { PreviewPick } from "./PreviewPicker";
import { RegistryContext } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@exodus/client-runtime/protocol/identity";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type { PreviewResourceRef } from "@exodus/contracts/protocol/resource-ref";
import {
  FILL_PREVIEW_VIEWPORT,
  type PreviewAppearancePreference,
  type PreviewEvent,
  type PreviewViewportSetting,
} from "@exodus/contracts/workspace";
import { normalizePreviewUrl } from "@exodus/shared/preview";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useContext, useRef, useState, useSyncExternalStore } from "react";
import { resolveExternalServerUrl } from "./browserTargetResolver";
import { previewRuntimeTabId } from "./previewRuntimeTabId";
import { desktopPreviewTakeover } from "./previewTakeover";
import type { PreviewViewAdapter } from "./PreviewContainerView";
import { PreviewStreamSurface, type PreviewStreamCommandHandle } from "./PreviewStreamSurface";
import {
  NEW_PREVIEW_SESSION_ID,
  navSummary,
  readPreviewSessionSnapshot,
  resolveCandidateThreadIds,
  type ResolvedPreviewSession,
} from "./previewSessionAdapter";
import {
  ConnectedPreviewWorkspace,
  DEFAULT_PREVIEW_APPEARANCE,
  type ConnectedPreviewWorkspaceProps,
  type PreviewWorkspaceStatus,
} from "./PreviewWorkspaceView";
import { withUiCleanup } from "~/ui/withUiCleanup";
import { AiOperationTakeoverBar } from "~/domains/files/writer-status/FileWriterBanner";
import {
  stagePreviewSelection,
  useActiveInteractionTarget,
} from "~/domains/interaction/target/useInteractionTarget";
import { isElectron } from "~/env";
import { readLocalApi } from "~/host/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import type { ViewProps } from "~/space/viewRegistry";
import { useQuietThreadShells } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { previewEnvironment } from "~/environments/workspace/collaboration";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { refreshPreviewStreamAccess } from "~/environments/workspace/previewStream";
import { useAtomCommand } from "~/rpc/atomHooks";
import { getDesktopBridge } from "~/platform/platformBridge";

export {
  ConnectedPreviewWorkspace,
  type ConnectedPreviewWorkspaceProps,
  type PreviewWorkspaceStatus,
};

function formatPreviewError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}

/** Production preview resource view registered with the Space view registry. */
export default function PreviewResourceView(props: ViewProps<"preview">) {
  const gt = useGT();
  const registry = useContext(RegistryContext) ?? appAtomRegistry;
  const environmentId = usePrimaryEnvironmentId();
  const domainProjection = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "bindings",
    "currentBindings",
    "rooms",
    "roomMembers",
    "forks",
  ]);
  const activeTarget = useActiveInteractionTarget();
  const quietThreadShells = useQuietThreadShells();

  const openPreviewCmd = useAtomCommand(previewEnvironment.open, {
    label: "open preview",
    reportFailure: false,
  });
  const resizePreviewCmd = useAtomCommand(previewEnvironment.resize, {
    label: "resize preview",
    reportFailure: false,
  });
  const adjustPreviewCmd = useAtomCommand(previewEnvironment.adjust, {
    label: "adjust preview",
    reportFailure: false,
  });
  const stopServerCmd = useAtomCommand(previewEnvironment.stopLocalServer, {
    reportFailure: false,
  });
  const clearProfileCmd = useAtomCommand(previewEnvironment.clearProfile, {
    reportFailure: false,
  });
  const browserProfiles = useClientSettings((settings) => settings.browserProfiles);
  const closePreviewCmd = useAtomCommand(previewEnvironment.close, {
    label: "close preview",
    reportFailure: false,
  });

  const candidateThreadIds =
    environmentId !== null
      ? resolveCandidateThreadIds({
          environmentId,
          domainState: domainProjection.state,
          activeConversationId: activeTarget?.conversationId ?? null,
          quietThreadShells,
        })
      : [];

  const candidateKey =
    environmentId !== null
      ? candidateThreadIds.map((threadId) => scopedThreadKey({ environmentId, threadId })).join("|")
      : "";

  const [openedSession, setOpenedSession] = useState<{
    readonly resourceSessionId: string;
    readonly tabId: string | null;
  }>({ resourceSessionId: props.resource.sessionId, tabId: null });
  const activeSessionId =
    props.resource.sessionId === NEW_PREVIEW_SESSION_ID &&
    openedSession.resourceSessionId === props.resource.sessionId &&
    openedSession.tabId !== null
      ? openedSession.tabId
      : props.resource.sessionId;

  const [reloadSignal, setReloadSignal] = useState(0);
  const [streamGone, setStreamGone] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const [preferredViewport, setPreferredViewport] =
    useState<PreviewViewportSetting>(FILL_PREVIEW_VIEWPORT);
  const [preferredColorScheme, setPreferredColorScheme] = useState<PreviewAppearancePreference>(
    DEFAULT_PREVIEW_APPEARANCE,
  );

  const streamCommandRef = useRef<PreviewStreamCommandHandle | null>(null);
  const lastEventRef = useRef<{ sessionId: string; event: PreviewEvent | null }>({
    sessionId: activeSessionId,
    event: null,
  });
  const cacheRef = useRef<ResolvedPreviewSession | null>(null);
  const queryErrorLabel = gt("Unable to query preview sessions.");

  const subscribeSession = (onStoreChange: () => void) => {
    if (environmentId === null) return () => {};
    const unsubscribes: Array<() => void> = [];
    const discoveredAtom = previewEnvironment.discoveredServers({ environmentId, input: {} });
    unsubscribes.push(
      registry.subscribe(discoveredAtom, () => {
        onStoreChange();
      }),
    );

    const eventsAtom = previewEnvironment.events({ environmentId, input: {} });
    unsubscribes.push(
      registry.subscribe(eventsAtom, (result) => {
        if (AsyncResult.isSuccess(result) && result.value.tabId === activeSessionId) {
          lastEventRef.current = { sessionId: activeSessionId, event: result.value };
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
      sessionId: activeSessionId,
      candidateKey,
      queryErrorLabel,
      lastEvent:
        lastEventRef.current.sessionId === activeSessionId ? lastEventRef.current.event : null,
      cacheRef,
    });

  const current = useSyncExternalStore(subscribeSession, getSessionSnapshot, getSessionSnapshot);
  const [pickReady, setPickReady] = useState(false);
  const [pick, setPick] = useState<(PreviewPick & { scope: string }) | null>(null);
  const page = current.snapshot;
  const pickScope = JSON.stringify([
    environmentId,
    activeTarget?.conversationId,
    page?.threadId,
    page?.tabId,
    page?.navStatus._tag,
    navSummary(page).url,
  ]);
  if (pick && (!props.visible || !pickReady || pick.scope !== pickScope)) setPick(null);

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
  const effectiveViewport = snapshot?.viewport ?? preferredViewport;
  const effectiveColorScheme = snapshot?.colorScheme ?? preferredColorScheme;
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
  if (activeSessionId === NEW_PREVIEW_SESSION_ID && snapshot === null) {
    status = "idle";
  } else if (streamError || current.error || nav.navError) {
    status = "error";
  } else if (streamGone || current.closed) {
    status = "disconnected";
  } else if (snapshot !== null) {
    status = "live";
  } else if (!current.listLoaded) {
    status = "loading";
  } else {
    status = "idle";
  }

  const activeResource: PreviewResourceRef =
    snapshot !== null ? { kind: "preview", sessionId: snapshot.tabId } : props.resource;

  const desktopTakeover =
    runtimeTabId !== null && snapshot !== null
      ? desktopPreviewTakeover({
          ...(snapshot.automationOwner === undefined
            ? {}
            : { automationOwner: snapshot.automationOwner }),
          navigating: nav.isNavigating,
          pageTitle: nav.pageTitle,
        })
      : null;
  const adapter: PreviewViewAdapter | null =
    snapshot === null || status !== "live"
      ? null
      : runtimeTabId !== null
        ? {
            kind: "desktop",
            runtimeTabId,
            layoutVersion: `${snapshot.updatedAt}:${snapshot.viewport?._tag ?? "fill"}`,
            ...(desktopTakeover
              ? {
                  takeover: (
                    <AiOperationTakeoverBar
                      surface="preview"
                      phase={desktopTakeover.phase}
                      actor={desktopTakeover.actor}
                      step={desktopTakeover.step}
                      boundary={gt(
                        "Clicks in the desktop page take over inside Electron. This view cannot confirm that handoff.",
                      )}
                    />
                  ),
                }
              : {}),
          }
        : {
            kind: "stream",
            renderStream: (_resource: PreviewResourceRef, isVisible: boolean) => (
              <PreviewStreamSurface
                key={snapshot.tabId}
                pick={pick}
                onPickReady={setPickReady}
                environmentId={environmentId}
                threadId={snapshot.threadId}
                tabId={snapshot.tabId}
                visible={isVisible}
                reloadSignal={reloadSignal}
                onCommandHandle={(handle) => {
                  streamCommandRef.current = handle;
                }}
                onGone={() => setStreamGone(true)}
                onHostSetup={(message) => setStreamError(message)}
              />
            ),
          };

  const externalUrl = nav.url ? resolveExternalServerUrl(environmentId, nav.url) : null;

  const refreshCandidateLists = () => {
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

  const openSessionForUrl = async (normalizedUrl: string) => {
    const threadId = candidateThreadIds[0] ?? null;
    if (threadId === null) {
      setActionError(gt("Open a conversation before launching a browser preview."));
      return;
    }
    setIsOpening(true);
    setActionError(null);
    setStreamError(null);
    setStreamGone(false);
    return withUiCleanup(
      async () => {
        const result = await openPreviewCmd({
          environmentId,
          input: {
            threadId,
            url: normalizedUrl,
            runtime: "server",
            viewport: effectiveViewport,
            colorScheme: effectiveColorScheme,
            reveal: false,
          },
        });
        if (AsyncResult.isSuccess(result)) {
          setOpenedSession({
            resourceSessionId: props.resource.sessionId,
            tabId: result.value.tabId,
          });
          cacheRef.current = null;
          refreshCandidateLists();
          return;
        }
        const message =
          result._tag === "Failure"
            ? formatPreviewError(Cause.squash(result.cause), gt("Could not open browser preview."))
            : gt("Could not open browser preview.");
        setActionError(message);
      },
      () => {
        setIsOpening(false);
      },
    );
  };

  const handleNavigate = (rawUrl: string) => {
    setPick(null);
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizePreviewUrl(rawUrl);
    } catch (error) {
      setActionError(
        formatPreviewError(error, gt("Enter a valid http(s) URL or host such as localhost:3000.")),
      );
      return;
    }
    setActionError(null);

    if (snapshot !== null && status === "live") {
      if (runtimeTabId && typeof window !== "undefined") {
        void getDesktopBridge()?.preview.navigate(runtimeTabId, normalizedUrl);
        return;
      }
      const sent = streamCommandRef.current?.send({ type: "navigate", url: normalizedUrl });
      if (!sent) {
        setActionError(gt("Preview stream is not connected yet. Try again in a moment."));
      }
      return;
    }

    void openSessionForUrl(normalizedUrl);
  };

  const handleBack = () => {
    setPick(null);
    if (!snapshot || !snapshot.canGoBack) return;
    if (runtimeTabId && typeof window !== "undefined") {
      void getDesktopBridge()?.preview.goBack(runtimeTabId);
      return;
    }
    streamCommandRef.current?.send({ type: "history", delta: -1 });
  };

  const handleForward = () => {
    setPick(null);
    if (!snapshot || !snapshot.canGoForward) return;
    if (runtimeTabId && typeof window !== "undefined") {
      void getDesktopBridge()?.preview.goForward(runtimeTabId);
      return;
    }
    streamCommandRef.current?.send({ type: "history", delta: 1 });
  };

  const handleStopLoading = () => {
    if (!snapshot) return;
    if (runtimeTabId && typeof window !== "undefined") {
      void getDesktopBridge()?.preview.stopLoading(runtimeTabId);
      return;
    }
    streamCommandRef.current?.send({ type: "stopLoading" });
  };

  const handleReload = () => {
    setPick(null);
    if (runtimeTabId && typeof window !== "undefined") {
      void getDesktopBridge()?.preview.refresh(runtimeTabId);
    } else if (!streamCommandRef.current?.send({ type: "reload", ignoreCache: false })) {
      setReloadSignal((count) => count + 1);
    }
    if (snapshot) {
      void adjustPreviewCmd({
        environmentId,
        input: {
          threadId: snapshot.threadId as ThreadId,
          tabId: snapshot.tabId,
          hardReload: false,
        },
      });
    }
  };

  const handleSelectViewport = async (nextViewport: PreviewViewportSetting) => {
    setPick(null);
    setPreferredViewport(nextViewport);
    if (!snapshot) return;
    setActionError(null);
    if (!runtimeTabId) {
      streamCommandRef.current?.send({ type: "viewport", setting: nextViewport });
    }
    const result = await resizePreviewCmd({
      environmentId,
      input: {
        threadId: snapshot.threadId as ThreadId,
        tabId: snapshot.tabId,
        viewport: nextViewport,
      },
    });
    if (result._tag === "Failure") {
      setActionError(
        formatPreviewError(Cause.squash(result.cause), gt("Could not resize preview viewport.")),
      );
    }
  };

  const handleSelectColorScheme = async (nextScheme: PreviewAppearancePreference) => {
    setPreferredColorScheme(nextScheme);
    if (!snapshot) return;
    setActionError(null);
    if (runtimeTabId && typeof window !== "undefined") {
      void getDesktopBridge()?.preview.setColorScheme(runtimeTabId, nextScheme);
    }
    const result = await adjustPreviewCmd({
      environmentId,
      input: {
        threadId: snapshot.threadId as ThreadId,
        tabId: snapshot.tabId,
        colorScheme: nextScheme,
      },
    });
    if (result._tag === "Failure") {
      setActionError(
        formatPreviewError(Cause.squash(result.cause), gt("Could not update preview appearance.")),
      );
    }
  };

  const handleCloseSession = async () => {
    setPick(null);
    if (!snapshot) return;
    setActionError(null);
    const result = await closePreviewCmd({
      environmentId,
      input: {
        threadId: snapshot.threadId as ThreadId,
        tabId: snapshot.tabId,
      },
    });
    if (AsyncResult.isSuccess(result)) {
      setOpenedSession({ resourceSessionId: props.resource.sessionId, tabId: null });
      setStreamGone(false);
      setStreamError(null);
      cacheRef.current = null;
      refreshCandidateLists();
      return;
    }
    if (result._tag === "Failure") {
      setActionError(
        formatPreviewError(Cause.squash(result.cause), gt("Could not close preview session.")),
      );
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
    setActionError(null);
    setStreamError(null);
    setStreamGone(false);
    cacheRef.current = null;
    refreshPreviewStreamAccess(environmentId);
    refreshCandidateLists();
  };

  return (
    <ConnectedPreviewWorkspace
      resource={activeResource}
      visible={props.visible}
      status={status}
      adapter={adapter}
      {...(adapter?.kind === "stream"
        ? {
            elementPicker: {
              active: pick !== null,
              enabled: pickReady && !!activeTarget && props.visible && !nav.isNavigating,
              toggle: () => {
                if (pick || !activeTarget) return setPick(null);
                const cancel = () => setPick(null);
                setPick({
                  scope: pickScope,
                  cancel,
                  fail: () => {
                    cancel();
                    setActionError(gt("Could not capture this selection."));
                  },
                  attach: (file, label) => {
                    cancel();
                    void stagePreviewSelection(activeTarget, environmentId, file, label).catch(() =>
                      setActionError(gt("Could not capture this selection.")),
                    );
                  },
                });
              },
            },
          }
        : {})}
      url={nav.url}
      pageTitle={nav.pageTitle}
      viewport={effectiveViewport}
      colorScheme={effectiveColorScheme}
      canGoBack={snapshot?.canGoBack ?? false}
      canGoForward={snapshot?.canGoForward ?? false}
      isNavigating={nav.isNavigating}
      isOpening={isOpening}
      errorMessage={streamError ?? current.error ?? nav.navError}
      actionError={actionError}
      discoveredServers={current.discoveredServers}
      browserProfiles={browserProfiles}
      onStopDiscoveredServer={(server) => {
        if (environmentId === null || server.pid === null) return;
        void stopServerCmd({
          environmentId,
          input: { pid: server.pid, port: server.port },
        }).then((result) => {
          if (result._tag === "Failure") {
            setActionError(gt("Could not stop the local server."));
          }
        });
      }}
      onClearBrowserProfile={(profileId) => {
        if (environmentId === null) return;
        void clearProfileCmd({
          environmentId,
          input: { profileId },
        }).then((result) => {
          if (result._tag === "Failure") {
            setActionError(gt("Could not clear the browser profile."));
          }
        });
      }}
      canOpenExternal={externalUrl !== null}
      onNavigate={handleNavigate}
      onBack={handleBack}
      onForward={handleForward}
      onStopLoading={handleStopLoading}
      onSelectViewport={(nextViewport) => void handleSelectViewport(nextViewport)}
      onSelectColorScheme={(nextScheme) => void handleSelectColorScheme(nextScheme)}
      onDismissActionError={() => setActionError(null)}
      {...(snapshot
        ? { onReload: handleReload, onCloseSession: () => void handleCloseSession() }
        : {})}
      {...(externalUrl ? { onOpenExternal: handleOpenExternal } : {})}
      onRetry={handleRetry}
    />
  );
}
