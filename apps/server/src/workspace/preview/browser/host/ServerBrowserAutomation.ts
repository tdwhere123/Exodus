// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - Playwright callbacks run outside the Effect runtime.
import {
  type PreviewAutomationClickInput,
  type PreviewAutomationDialogInput,
  type PreviewAutomationDragInput,
  type PreviewAutomationEvaluateInput,
  type PreviewAutomationHoverInput,
  type PreviewAutomationNavigateInput,
  type PreviewAutomationOpenInput,
  type PreviewAutomationPressInput,
  type PreviewAutomationRequest,
  type PreviewAutomationResizeInput,
  type PreviewAutomationScrollInput,
  type PreviewAutomationSelectInput,
  type PreviewAutomationSetColorSchemeInput,
  type PreviewAutomationSnapshotInput,
  type PreviewAutomationTypeInput,
  type PreviewAutomationUploadInput,
  type PreviewAutomationWaitForInput,
} from "@exodus/contracts/workspace";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { normalizePreviewUrl } from "@exodus/shared/preview";
import { resolvePreviewViewport } from "@exodus/shared/previewViewport";
import { constVoid } from "effect/Function";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { BrowserControlInterrupted } from "../../session/SessionControl.ts";
import * as ServerBrowserPage from "../ServerBrowserPage.ts";
import {
  NAVIGATION_TIMEOUT_MS,
  READ_OPERATIONS,
  SERVER_HOST_CLIENT_ID,
  UNATTACHED_FILL_VIEWPORT,
  awaitViewer,
  fixedViewportSize,
  tabKey,
  type ServerTab,
} from "./ServerBrowserTab.ts";
import type { ServerBrowserRuntime } from "./ServerBrowserRuntime.ts";

const DESKTOP_RESIZE_WAIT_MS = 1000;
const DESKTOP_PAINT_CAPTURE = {
  format: "jpeg",
  quality: 1,
  clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 },
} as const;
const REVEAL_VIEWER_WAIT_MS = 1000;
const REVEAL_DESKTOP_SHOWN_WAIT_MS = 3000;
const RENDER_SCALE = 2;

export const installAutomation = (rt: ServerBrowserRuntime) => {
  const tabs = rt.tabs;
  const manager = rt.manager;
  const broker = rt.broker;
  const desktopChannel = rt.desktopChannel;
  const runPromise = rt.runPromise;
  const statusWithTitle = ((...args: Parameters<ServerBrowserRuntime["statusWithTitle"]>) =>
    rt.statusWithTitle(...args)) as ServerBrowserRuntime["statusWithTitle"];
  const latestThreadTab = ((...args: Parameters<ServerBrowserRuntime["latestThreadTab"]>) =>
    rt.latestThreadTab(...args)) as ServerBrowserRuntime["latestThreadTab"];
  const findTab = ((...args: Parameters<ServerBrowserRuntime["findTab"]>) =>
    rt.findTab(...args)) as ServerBrowserRuntime["findTab"];
  const resolveOpenProfile = ((...args: Parameters<ServerBrowserRuntime["resolveOpenProfile"]>) =>
    rt.resolveOpenProfile(...args)) as ServerBrowserRuntime["resolveOpenProfile"];
  const closeIdleAgentTabs = ((...args: Parameters<ServerBrowserRuntime["closeIdleAgentTabs"]>) =>
    rt.closeIdleAgentTabs(...args)) as ServerBrowserRuntime["closeIdleAgentTabs"];
  const openTab = ((...args: Parameters<ServerBrowserRuntime["openTab"]>) =>
    rt.openTab(...args)) as ServerBrowserRuntime["openTab"];
  const navigate = ((...args: Parameters<ServerBrowserRuntime["navigate"]>) =>
    rt.navigate(...args)) as ServerBrowserRuntime["navigate"];
  const assertNavigationSucceeded = ((
    ...args: Parameters<ServerBrowserRuntime["assertNavigationSucceeded"]>
  ) => rt.assertNavigationSucceeded(...args)) as ServerBrowserRuntime["assertNavigationSucceeded"];
  const dropTab = ((...args: Parameters<ServerBrowserRuntime["dropTab"]>) =>
    rt.dropTab(...args)) as ServerBrowserRuntime["dropTab"];
  const isVisible = ((...args: Parameters<ServerBrowserRuntime["isVisible"]>) =>
    rt.isVisible(...args)) as ServerBrowserRuntime["isVisible"];
  const requireTab = ((...args: Parameters<ServerBrowserRuntime["requireTab"]>) =>
    rt.requireTab(...args)) as ServerBrowserRuntime["requireTab"];
  const resolveDialog = ((...args: Parameters<ServerBrowserRuntime["resolveDialog"]>) =>
    rt.resolveDialog(...args)) as ServerBrowserRuntime["resolveDialog"];
  const updateFileChooserInterception = ((
    ...args: Parameters<ServerBrowserRuntime["updateFileChooserInterception"]>
  ) =>
    rt.updateFileChooserInterception(
      ...args,
    )) as ServerBrowserRuntime["updateFileChooserInterception"];
  const markUsed = ((...args: Parameters<ServerBrowserRuntime["markUsed"]>) =>
    rt.markUsed(...args)) as ServerBrowserRuntime["markUsed"];
  const stopRecording = ((...args: Parameters<ServerBrowserRuntime["stopRecording"]>) =>
    rt.stopRecording(...args)) as ServerBrowserRuntime["stopRecording"];
  const startRecording = ((...args: Parameters<ServerBrowserRuntime["startRecording"]>) =>
    rt.startRecording(...args)) as ServerBrowserRuntime["startRecording"];
  const recordAction = ((...args: Parameters<ServerBrowserRuntime["recordAction"]>) =>
    rt.recordAction(...args)) as ServerBrowserRuntime["recordAction"];
  const pointerFor = ((...args: Parameters<ServerBrowserRuntime["pointerFor"]>) =>
    rt.pointerFor(...args)) as ServerBrowserRuntime["pointerFor"];
  const withScreencastsPaused = ((
    ...args: Parameters<ServerBrowserRuntime["withScreencastsPaused"]>
  ) => rt.withScreencastsPaused(...args)) as ServerBrowserRuntime["withScreencastsPaused"];
  const applySetting = ((...args: Parameters<ServerBrowserRuntime["applySetting"]>) =>
    rt.applySetting(...args)) as ServerBrowserRuntime["applySetting"];
  const applyRendering = ((...args: Parameters<ServerBrowserRuntime["applyRendering"]>) =>
    rt.applyRendering(...args)) as ServerBrowserRuntime["applyRendering"];
  const measureDesktopViewport = ((
    ...args: Parameters<ServerBrowserRuntime["measureDesktopViewport"]>
  ) => rt.measureDesktopViewport(...args)) as ServerBrowserRuntime["measureDesktopViewport"];
  const uploadFiles = ((...args: Parameters<ServerBrowserRuntime["uploadFiles"]>) =>
    rt.uploadFiles(...args)) as ServerBrowserRuntime["uploadFiles"];
  const loadErrorOf = ((...args: Parameters<ServerBrowserRuntime["loadErrorOf"]>) =>
    rt.loadErrorOf(...args)) as ServerBrowserRuntime["loadErrorOf"];
  const resolveNavigationUrl = ((
    ...args: Parameters<ServerBrowserRuntime["resolveNavigationUrl"]>
  ) => rt.resolveNavigationUrl(...args)) as ServerBrowserRuntime["resolveNavigationUrl"];

  const runOperation = async (
    request: PreviewAutomationRequest,
    deadlineMs: number,
  ): Promise<unknown> => {
    const input = request.input;
    switch (request.operation) {
      case "status":
        return statusWithTitle(
          request.tabId === undefined
            ? latestThreadTab(request.threadId, request.agentSessionId)
            : tabs.get(tabKey(request.threadId, request.tabId)),
          request.agentSessionId,
        );
      case "open": {
        if (!request.agentSessionId)
          throw new BrowserControlInterrupted({
            message: "The agent session is missing. Reconnect the provider.",
          });
        const open = input as PreviewAutomationOpenInput;
        const url = open.url === undefined ? undefined : normalizePreviewUrl(open.url);
        const reuse = open.reuseExistingTab ?? true;
        if (
          reuse &&
          !request.tabIdExplicit &&
          [...tabs.values()].filter(
            (tab) =>
              tab.threadId === request.threadId && tab.control.agentId === request.agentSessionId,
          ).length > 1
        )
          throw new BrowserControlInterrupted({
            message: "Multiple tabs are open. Pass tabId or reuseExistingTab=false.",
            reason: "tabRequired",
          });

        const found =
          reuse && request.tabId !== undefined
            ? await runPromise(
                findTab(request.threadId, request.tabId).pipe(
                  Effect.catchTags({
                    ServerBrowserTabNotFoundError: () => Effect.void,
                  }),
                ),
              )
            : undefined;
        if (reuse && request.tabIdExplicit && !found) {
          const { sessions } = await runPromise(
            manager.list({ threadId: ThreadId.make(request.threadId) }),
          );
          const desktop = sessions.some(
            (session) => session.tabId === request.tabId && session.runtime !== "server",
          );
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: desktop ? "PreviewAutomationExecutionError" : "PreviewAutomationTabNotFoundError",
            message: desktop
              ? "This tab belongs to the desktop runtime. This environment's server browser cannot control desktop tabs. Omit tabId to open a server tab instead."
              : "The requested server preview tab does not exist.",
          });
        }
        // Reusing another session's tab requires explicit tabId; reading it grants no implicit takeover.
        const existing =
          found && (request.tabIdExplicit || found.control.agentId === request.agentSessionId)
            ? found
            : undefined;
        const navigationTimeout = Math.min(request.timeoutMs, NAVIGATION_TIMEOUT_MS);
        const profileId = existing ? undefined : resolveOpenProfile(open.profileId);
        if (!existing) closeIdleAgentTabs();
        const tab =
          existing ??
          (await runPromise(
            openTab(
              {
                threadId: request.threadId,
                ...(url ? { url } : {}),
                ...(profileId === undefined ? {} : { profileId }),
                runtime: "server",
                reveal: false,
                automationOwner: request.agentSessionId,
              },
              { reclaimIdleSlot: true },
            ),
          ));
        if (existing?.dialog)
          throw new BrowserControlInterrupted({
            message:
              "A browser dialog is pending. Read preview_status and use preview_dialog first.",
            reason: "dialogPending",
          });
        return tab.control.agent(
          request.agentSessionId,
          async () => {
            if (tab.dialog)
              throw new BrowserControlInterrupted({
                message:
                  "A browser dialog is pending. Read preview_status and use preview_dialog first.",
                reason: "dialogPending",
              });
            if (existing) {
              if (url) await navigate(tab, url, "load", navigationTimeout);
            } else {
              // A failed open returns no tabId; a leftover hidden tab would block later reuse.
              await Promise.resolve(tab.initialNavigation)
                .then(async () => {
                  if (url) {
                    await tab.page
                      .waitForLoadState("load", { timeout: navigationTimeout })
                      .catch(constVoid);
                  }
                  assertNavigationSucceeded(tab);
                })
                .catch(async (cause: unknown) => {
                  // Playwright rejects downloads too; their tab must survive to save the file.
                  if (cause instanceof Error && cause.message.includes("Download is starting")) {
                    throw cause;
                  }
                  await runPromise(manager.close({ threadId: tab.threadId, tabId: tab.tabId }));
                  dropTab(tab, false);
                  throw cause;
                });
            }
            const reveal = open.open ?? open.show;
            let shown: Promise<void> | undefined;
            if (reveal !== false) {
              await runPromise(
                manager.requestReveal({
                  threadId: tab.threadId,
                  tabId: tab.tabId,
                  force: reveal === true,
                }),
              );
              // Only an explicit show is sure to reach a client; desktop tabs are visible without a viewer.
              const remainingMs = deadlineMs - performance.now();
              if (reveal === true && tab.viewers.size === 0 && tab.desktop === null)
                shown = awaitViewer(tab, Math.min(REVEAL_VIEWER_WAIT_MS, remainingMs));
              // A desktop panel reports the revealed tab shown a few hops after the reveal.
              else if (reveal === true && !isVisible(tab))
                shown = runPromise(
                  desktopChannel.awaitShown(
                    tab,
                    Math.max(0, Math.min(REVEAL_DESKTOP_SHOWN_WAIT_MS, remainingMs)),
                  ),
                ).then(constVoid);
            }
            await shown;
            return statusWithTitle(tab, request.agentSessionId);
          },
          deadlineMs,
        );
      }
      case "recordingStop": {
        if (
          !request.tabIdExplicit &&
          [...tabs.values()].filter(
            (candidate) =>
              candidate.threadId === request.threadId &&
              candidate.control.agentId === request.agentSessionId,
          ).length > 1
        )
          throw new BrowserControlInterrupted({
            message:
              "Multiple tabs belong to this agent session. Pass a tabId from preview_open or preview_status tabs.",
            reason: "tabRequired",
          });
        const recordings = [...tabs.values()].filter(
          (candidate) =>
            candidate.threadId === request.threadId &&
            candidate.control.agentMayAct(request.agentSessionId ?? "") &&
            (candidate.recording || candidate.recordingStart),
        );
        const targetTabId =
          request.tabId ?? latestThreadTab(request.threadId, request.agentSessionId)?.tabId;
        const tab =
          recordings.find((candidate) => candidate.tabId === targetTabId) ??
          (!request.tabIdExplicit && recordings.length === 1 ? recordings[0] : undefined);
        if (!tab) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationRecordingNotActiveError",
            message: "No recording is active for this thread.",
          });
        }
        // A stop cannot act twice (a retry finds no recording);
        // dropping a late one would leave capture running.
        return tab.control.agent(request.agentSessionId ?? "", () => stopRecording(tab));
      }
    }
    const tab = await requireTab(request);
    // Closing must unblock an action waiting on a dialog, without queueing behind it.
    if (request.operation === "close") {
      if (tab.control.agentId === null)
        throw new BrowserControlInterrupted({
          message: "This tab has no agent owner. Ask the user to close it in the browser panel.",
          reason: "unclaimedTab",
        });
      if (tab.control.controller !== null)
        throw new BrowserControlInterrupted({
          message: "A human controls this tab.",
          reason: "humanControl",
        });
      await runPromise(manager.close({ threadId: tab.threadId, tabId: tab.tabId }));
      dropTab(tab, false);
      return {};
    }
    // Resolve dialogs outside the queue, with ownership checked, to unblock waiting clicks.
    if (request.operation === "dialog") {
      if (tab.control.controller !== null)
        throw new BrowserControlInterrupted({
          message: "A human controls this tab.",
          reason: "humanControl",
        });
      await resolveDialog(tab, input as PreviewAutomationDialogInput);
      return statusWithTitle(tab, request.agentSessionId);
    }
    const agentSessionId = request.agentSessionId!;

    if (
      READ_OPERATIONS.has(request.operation) &&
      tab.control.agentId !== agentSessionId &&
      !tab.control.agentCanActNow(agentSessionId)
    ) {
      return tab.control.observe(async () => {
        if (tab.dialog)
          throw new BrowserControlInterrupted({
            message: "A browser dialog is pending. Read preview_status.",
            reason: "dialogPending",
          });
        return executeTabOperation(tab, request, deadlineMs);
      });
    }
    return tab.control.agent(
      agentSessionId,
      async () => {
        if (tab.dialog)
          throw new BrowserControlInterrupted({
            message:
              "A browser dialog is pending. Read preview_status and use preview_dialog first.",
            reason: "dialogPending",
          });
        const generation = tab.control.generation;
        tab.agentOperating = !READ_OPERATIONS.has(request.operation);
        updateFileChooserInterception(tab);
        try {
          return await executeTabOperation(tab, request, deadlineMs);
        } finally {
          tab.agentOperating = false;
          updateFileChooserInterception(tab);
          if (generation !== tab.control.generation) ServerBrowserPage.invalidateRefs(tab.page);
        }
      },
      deadlineMs,
    );
  };

  const executeTabOperation = async (
    tab: ServerTab,
    request: PreviewAutomationRequest,
    deadlineMs: number,
  ) => {
    const input = request.input;
    switch (request.operation) {
      case "navigate": {
        const navigateInput = input as PreviewAutomationNavigateInput;
        await recordAction(tab, "navigate", () =>
          navigate(
            tab,
            resolveNavigationUrl(navigateInput),
            navigateInput.readiness ?? "load",
            navigateInput.timeoutMs ?? request.timeoutMs,
          ),
        );
        return statusWithTitle(tab, request.agentSessionId);
      }
      case "resize": {
        const setting = resolvePreviewViewport(input as PreviewAutomationResizeInput);
        const from = fixedViewportSize(tab.setting);
        const to = fixedViewportSize(setting);
        const drawn = tab.desktopResize.promise;
        await runPromise(
          manager.resize({ threadId: tab.threadId, tabId: tab.tabId, viewport: setting }),
        );
        await applySetting(tab, setting);
        if (!tab.desktop) {
          return {
            tabId: tab.tabId,
            setting,
            viewport: tab.page.viewportSize() ?? UNATTACHED_FILL_VIEWPORT,
          };
        }
        const changed =
          tab.desktopResizeUndrawn || from?.width !== to?.width || from?.height !== to?.height;
        const remainingMs = () => Math.max(0, deadlineMs - performance.now());
        const within = <A>(promise: Promise<A>, ms: number) =>
          runPromise(
            Effect.promise(() => promise).pipe(
              Effect.timeoutOption(ms),
              Effect.map(Option.getOrNull),
            ),
          );
        // The desktop draws the new size after the session update; its page resize says it has.
        // Half the time left keeps room for the read, which runs even if nothing was drawn,
        // because a page can keep another size than the one asked for.
        let undrawn = false;
        if (changed) {
          // Electron resizes no hidden guest it does not paint; a pending capture makes the desktop paint it.
          let waiting = true;
          void (async () => {
            while (waiting && !tab.closing) {
              await tab.cdp.send("Page.captureScreenshot", DESKTOP_PAINT_CAPTURE);
            }
          })().catch(constVoid);
          try {
            undrawn =
              (await within(
                drawn.then(() => true),
                Math.min(DESKTOP_RESIZE_WAIT_MS, remainingMs() / 2),
              )) === null;
          } finally {
            waiting = false;
          }
        }
        const changes = tab.desktopViewportChanges;
        const measured = await within(measureDesktopViewport(tab), remainingMs());
        // A window that does not paint, such as a minimized one, never draws the new size.
        // Fill asks for no size, so only a fixed one can be missed.
        tab.desktopResizeUndrawn =
          undrawn &&
          to !== null &&
          (measured?.width !== to.width || measured?.height !== to.height);
        if (tab.desktopResizeUndrawn) {
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message:
              "The desktop did not draw the page at the new size. Show or restore the T3 Code window and try again.",
          });
        }
        // Only a read after the draw, with no page resize or load during it, measures this resize.
        return {
          tabId: tab.tabId,
          setting,
          ...(measured && tab.desktopViewportChanges === changes ? { viewport: measured } : {}),
        };
      }
      case "setColorScheme": {
        const { colorScheme } = input as PreviewAutomationSetColorSchemeInput;
        const snapshot = await runPromise(
          manager.adjust({ threadId: tab.threadId, tabId: tab.tabId, colorScheme }),
        );
        await applyRendering(tab, snapshot);
        return { tabId: tab.tabId, colorScheme };
      }
      case "snapshot": {
        const snapshotInput = input as PreviewAutomationSnapshotInput | undefined;
        const rendering = {
          ...tab,
          renderScale: tab.desktop ? "display" : RENDER_SCALE,
          fullScreenshot: snapshotInput?.fullScreenshot,
        } as const;
        const snapshot = await withScreencastsPaused(tab, () =>
          snapshotInput?.pixelsRequired === false
            ? ServerBrowserPage.snapshotMetadata(rendering)
            : ServerBrowserPage.snapshot(rendering),
        );
        const loadError = loadErrorOf(tab);
        return loadError ? { ...snapshot, url: loadError.url, loadError } : snapshot;
      }
      case "click": {
        // Time spent queued behind other work on this tab counts against the broker's deadline.
        const clickInput = {
          ...(input as PreviewAutomationClickInput),
          timeoutMs: Math.max(1, Math.floor(deadlineMs - performance.now())),
        };
        await recordAction(tab, "click", () =>
          ServerBrowserPage.click(tab.page, clickInput, pointerFor(tab)),
        );
        return undefined;
      }
      case "hover":
        return recordAction(tab, "hover", () =>
          ServerBrowserPage.hover(tab.page, input as PreviewAutomationHoverInput, pointerFor(tab)),
        );
      case "select":
        return recordAction(tab, "select", () =>
          ServerBrowserPage.select(tab.page, input as PreviewAutomationSelectInput),
        );
      case "drag":
        return recordAction(tab, "drag", () =>
          ServerBrowserPage.drag(tab.page, input as PreviewAutomationDragInput, pointerFor(tab)),
        );
      case "upload":
        return recordAction(tab, "upload", () =>
          uploadFiles(tab, input as PreviewAutomationUploadInput),
        );
      case "type":
        return recordAction(tab, "type", () =>
          ServerBrowserPage.type(tab.page, input as PreviewAutomationTypeInput),
        );
      case "press":
        return recordAction(tab, "press", () =>
          ServerBrowserPage.press(tab.page, input as PreviewAutomationPressInput),
        );
      case "scroll":
        return recordAction(tab, "scroll", () =>
          ServerBrowserPage.scroll(tab.page, input as PreviewAutomationScrollInput),
        );
      case "evaluate":
        return ServerBrowserPage.evaluate(
          tab.cdp,
          input as PreviewAutomationEvaluateInput,
          request.timeoutMs,
        );
      case "waitFor":
        return ServerBrowserPage.waitFor(tab.page, input as PreviewAutomationWaitForInput);
      case "recordingStart": {
        const recording = await startRecording(tab);
        return { tabId: tab.tabId, recording: true, startedAt: recording.startedAt };
      }
    }
  };

  const handleRequest = (connectionId: string, request: PreviewAutomationRequest) =>
    Effect.tryPromise({
      try: () =>
        runOperation(request, performance.now() + request.timeoutMs).finally(() =>
          markUsed(request),
        ),
      catch: ServerBrowserPage.toOperationError,
    }).pipe(
      Effect.match({
        onSuccess: (result) => ({ ok: true as const, result }),
        onFailure: (error) => ({
          ok: false as const,
          error: {
            _tag: error.tag,
            message: error.message,
            ...(error.detail === undefined ? {} : { detail: error.detail }),
          },
        }),
      }),
      Effect.flatMap((outcome) =>
        broker.respond({
          clientId: SERVER_HOST_CLIENT_ID,
          connectionId,
          requestId: request.requestId,
          ...outcome,
        }),
      ),
      Effect.ignore,
    );

  rt.handleRequest = handleRequest;
};
