// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - Playwright callbacks run outside the Effect runtime.
import {
  FILL_PREVIEW_VIEWPORT,
  INCOGNITO_BROWSER_PROFILE_ID,
  type PreviewSessionSnapshot,
} from "@exodus/contracts/workspace";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import { constVoid } from "effect/Function";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as NodeCrypto from "node:crypto";
import type { BrowserContext, Page } from "playwright-core";

import { toOperationError } from "@exodus/preview-core/host";
import { withoutDataPayload } from "@exodus/preview-core/page";
import {
  ERR_ABORTED_DESCRIPTION,
  PREVIEW_URL_MAX_LENGTH,
  SessionControl,
  parseNetError,
} from "@exodus/preview-core/state";
import * as ServerBrowserPage from "../ServerBrowserPage.ts";
import { presentAsChrome } from "../ServerBrowserContexts.ts";
import { installPdfDocumentNavigation, isPdfAssetUrl } from "../PdfDocumentNavigation.ts";
import {
  ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS,
  NAVIGATION_TIMEOUT_MS,
  PAGE_CLOSE_GRACE_MS,
  ServerBrowserTabNotFoundError,
  UNATTACHED_FILL_VIEWPORT,
  fixedViewportSize,
  pushBounded,
  tabKey,
  type ServerTab,
} from "./ServerBrowserTab.ts";
import type { ServerBrowserRuntime } from "./ServerBrowserRuntime.ts";

const DESKTOP_ATTACH_TIMEOUT = "10 seconds";

export const installSession: (rt: ServerBrowserRuntime) => Effect.Effect<void, never, Scope.Scope> =
  Effect.fn("installSession")(function* (rt: ServerBrowserRuntime) {
    const tabs = rt.tabs;
    const pendingTabs = rt.pendingTabs;
    const closedPendingTabs = rt.closedPendingTabs;
    const adoptedPages = rt.adoptedPages;
    const manager = rt.manager;
    const desktopChannel = rt.desktopChannel;
    const contexts = rt.contexts;
    const host = rt.host;
    const runPromise = rt.runPromise;
    const dropTab = ((...args: Parameters<ServerBrowserRuntime["dropTab"]>) =>
      rt.dropTab(...args)) as ServerBrowserRuntime["dropTab"];
    const report = ((...args: Parameters<ServerBrowserRuntime["report"]>) =>
      rt.report(...args)) as ServerBrowserRuntime["report"];
    const reportLoaded = ((...args: Parameters<ServerBrowserRuntime["reportLoaded"]>) =>
      rt.reportLoaded(...args)) as ServerBrowserRuntime["reportLoaded"];
    const reportLiveTabs = ((...args: Parameters<ServerBrowserRuntime["reportLiveTabs"]>) =>
      rt.reportLiveTabs(...args)) as ServerBrowserRuntime["reportLiveTabs"];
    const offerFileChooser = ((...args: Parameters<ServerBrowserRuntime["offerFileChooser"]>) =>
      rt.offerFileChooser(...args)) as ServerBrowserRuntime["offerFileChooser"];
    const saveDownload = ((...args: Parameters<ServerBrowserRuntime["saveDownload"]>) =>
      rt.saveDownload(...args)) as ServerBrowserRuntime["saveDownload"];
    const recordCopies = ((...args: Parameters<ServerBrowserRuntime["recordCopies"]>) =>
      rt.recordCopies(...args)) as ServerBrowserRuntime["recordCopies"];
    const recordFrameCopies = ((...args: Parameters<ServerBrowserRuntime["recordFrameCopies"]>) =>
      rt.recordFrameCopies(...args)) as ServerBrowserRuntime["recordFrameCopies"];
    const applyRendering = ((...args: Parameters<ServerBrowserRuntime["applyRendering"]>) =>
      rt.applyRendering(...args)) as ServerBrowserRuntime["applyRendering"];
    const broadcastViewport = ((...args: Parameters<ServerBrowserRuntime["broadcastViewport"]>) =>
      rt.broadcastViewport(...args)) as ServerBrowserRuntime["broadcastViewport"];
    const clearAbortedNavigation = ((
      ...args: Parameters<ServerBrowserRuntime["clearAbortedNavigation"]>
    ) => rt.clearAbortedNavigation(...args)) as ServerBrowserRuntime["clearAbortedNavigation"];
    const settleStoppedNavigation = ((
      ...args: Parameters<ServerBrowserRuntime["settleStoppedNavigation"]>
    ) => rt.settleStoppedNavigation(...args)) as ServerBrowserRuntime["settleStoppedNavigation"];
    const settleAbortedNavigation = ((
      ...args: Parameters<ServerBrowserRuntime["settleAbortedNavigation"]>
    ) => rt.settleAbortedNavigation(...args)) as ServerBrowserRuntime["settleAbortedNavigation"];
    const closeFileChooser = ((...args: Parameters<ServerBrowserRuntime["closeFileChooser"]>) =>
      rt.closeFileChooser(...args)) as ServerBrowserRuntime["closeFileChooser"];
    const isFileChooserCurrent = ((
      ...args: Parameters<ServerBrowserRuntime["isFileChooserCurrent"]>
    ) => rt.isFileChooserCurrent(...args)) as ServerBrowserRuntime["isFileChooserCurrent"];
    const updateFileChooserInterception = ((
      ...args: Parameters<ServerBrowserRuntime["updateFileChooserInterception"]>
    ) =>
      rt.updateFileChooserInterception(
        ...args,
      )) as ServerBrowserRuntime["updateFileChooserInterception"];
    const broadcastControl = ((...args: Parameters<ServerBrowserRuntime["broadcastControl"]>) =>
      rt.broadcastControl(...args)) as ServerBrowserRuntime["broadcastControl"];
    const openTab = ((...args: Parameters<ServerBrowserRuntime["openTab"]>) =>
      rt.openTab(...args)) as ServerBrowserRuntime["openTab"];

    const reopenCrashedTab = async (tab: ServerTab) => {
      if (tab.desktop) return dropTab(tab, true);
      const key = tabKey(tab.threadId, tab.tabId);
      if (tabs.get(key) !== tab) return;
      const crash = {
        url: withoutDataPayload(tab.page.url()).slice(0, PREVIEW_URL_MAX_LENGTH),
        code: -2,
        description: "Page crashed",
      };
      tab.crash = crash;
      const reopening = (async () => {
        // The session must name the crash before a new page reads it, or it would load the URL again.
        await runPromise(
          manager
            .reportStatus({
              threadId: tab.threadId,
              tabId: tab.tabId,
              serverControlled: true,
              navStatus: { _tag: "LoadFailed", title: "", ...crash },
              canGoBack: false,
              canGoForward: false,
            })
            .pipe(Effect.ignore),
        );
        dropTab(tab, false, true);
        // A context that is still closing would take the new page down with it.
        if (tab.isolatedContext) await tab.page.context().close().catch(constVoid);
        const { sessions } = await runPromise(manager.list({ threadId: tab.threadId }));
        const snapshot = sessions.find(
          (session) => session.tabId === tab.tabId && session.runtime === "server",
        );
        if (!snapshot) {
          throw new ServerBrowserTabNotFoundError({ threadId: tab.threadId, tabId: tab.tabId });
        }
        return createTab(snapshot, tab.page.url());
      })().finally(() => {
        pendingTabs.delete(key);
        closedPendingTabs.delete(key);
      });
      // Reserved before the dead page leaves, so a lookup in between waits for its replacement.
      pendingTabs.set(key, { agentId: tab.control.agentId, promise: reopening });
      await reopening.catch(constVoid);
    };

    const unloadDesktopPage = async (page: Page) => {
      const unloaded = Promise.withResolvers<void>();
      const timeout = setTimeout(unloaded.resolve, PAGE_CLOSE_GRACE_MS);
      const binding = `__t3PreviewUnloaded${NodeCrypto.randomUUID().replaceAll("-", "")}`;
      void (async () => {
        await page.exposeFunction(binding, unloaded.resolve);
        await page.evaluate((name) => {
          const target = globalThis as unknown as {
            addEventListener: (type: string, listener: () => void) => void;
          };
          target.addEventListener("pagehide", () =>
            Reflect.apply(Reflect.get(target, name), target, []),
          );
        }, binding);
        await page.close({ runBeforeUnload: true });
      })().catch(unloaded.resolve);
      await unloaded.promise;
      clearTimeout(timeout);
    };

    const unloadingTabs = new WeakMap<ServerTab, Promise<void>>();
    yield* manager.registerBeforeClose((snapshots) =>
      Effect.promise(async () => {
        await Promise.all(
          snapshots.map((snapshot) => {
            const key = tabKey(snapshot.threadId, snapshot.tabId);
            const tab = tabs.get(key);
            if (!tab) {
              const opening = pendingTabs.get(key);
              if (!opening) return;
              closedPendingTabs.add(key);
              if (!opening.promise) return;
              const settled = Promise.withResolvers<void>();
              const timeout = setTimeout(settled.resolve, PAGE_CLOSE_GRACE_MS);
              void opening.promise.finally(settled.resolve).catch(constVoid);
              return settled.promise.finally(() => clearTimeout(timeout));
            }
            void tab.control.close().catch(constVoid);
            if (!tab.desktop || tab.dialog !== null) return;
            const pending = unloadingTabs.get(tab);
            if (pending) return pending;
            tab.closing = true;
            const unloading = unloadDesktopPage(tab.page);
            unloadingTabs.set(tab, unloading);
            return unloading;
          }),
        );
      }),
    );

    const desktopRenders = (snapshot: PreviewSessionSnapshot) =>
      desktopChannel.available && !snapshot.headless
        ? runPromise(
            Effect.gen(function* () {
              const key = { threadId: snapshot.threadId, tabId: snapshot.tabId };
              // A reloaded desktop mounts a thread's tabs again only once an event for it arrives,
              // and a renderer still reloading misses events, so repeat it until the wait ends.
              if (!(yield* desktopChannel.isAttached(key))) {
                yield* manager
                  .announce({ threadId: ThreadId.make(key.threadId), tabId: key.tabId })
                  .pipe(
                    Effect.ignore,
                    Effect.repeat(Schedule.spaced("1 second")),
                    Effect.forkScoped,
                  );
              }
              return yield* desktopChannel.awaitAttached(key, DESKTOP_ATTACH_TIMEOUT);
            }).pipe(Effect.scoped),
          )
        : Promise.resolve(false);

    const connectDesktop = async (snapshot: PreviewSessionSnapshot) => {
      const scope = await runPromise(Scope.make());
      try {
        const endpoint = await runPromise(
          desktopChannel
            .endpoint({ threadId: snapshot.threadId, tabId: snapshot.tabId })
            .pipe(Scope.provide(scope)),
        );
        const connected = await contexts.connectDesktopPage(endpoint);
        return {
          page: connected.page,
          close: async () => {
            await connected.browser.close().catch(constVoid);
            await runPromise(Scope.close(scope, Exit.void));
          },
        };
      } catch (cause) {
        await runPromise(Scope.close(scope, Exit.void));
        throw cause;
      }
    };

    const createTab = async (
      snapshot: PreviewSessionSnapshot,
      crashedUrl?: string,
    ): Promise<ServerTab> => {
      const opened: Array<() => Promise<void>> = [];
      try {
        return await setUpTab(snapshot, opened, crashedUrl);
      } catch (cause) {
        // An unpublished tab is in no list, so nothing else would ever close it.
        for (const close of opened.reverse()) await close().catch(constVoid);
        throw cause;
      }
    };

    const setUpTab = async (
      snapshot: PreviewSessionSnapshot,
      opened: Array<() => Promise<void>>,
      crashedUrl: string | undefined,
    ): Promise<ServerTab> => {
      const adopted = adoptedPages.get(tabKey(snapshot.threadId, snapshot.tabId));
      adoptedPages.delete(tabKey(snapshot.threadId, snapshot.tabId));
      const desktop =
        adopted === undefined && (await desktopRenders(snapshot))
          ? await connectDesktop(snapshot)
          : null;
      if (desktop) opened.push(desktop.close);
      // Attaching over CDP emulates a light scheme; a tab on System follows the desktop's.
      if (desktop) await desktop.page.emulateMedia({ colorScheme: null });
      // Otherwise a desktop that attaches late, or has no channel to draw it, shows its own page.
      if (!desktop) {
        await runPromise(
          manager
            .markHeadless({ threadId: ThreadId.make(snapshot.threadId), tabId: snapshot.tabId })
            .pipe(Effect.ignore),
        );
      }
      const isolatedContext =
        adopted === undefined &&
        desktop === null &&
        ((snapshot.automationOwner !== undefined && snapshot.profileId === undefined) ||
          snapshot.profileId === INCOGNITO_BROWSER_PROFILE_ID);
      const context =
        adopted?.page.context() ??
        desktop?.page.context() ??
        (await contexts.contextFor(
          snapshot.profileId ?? "default",
          isolatedContext ? tabKey(snapshot.threadId, snapshot.tabId) : undefined,
        ));
      if (isolatedContext) opened.push(() => context.close());
      if (adopted?.page.isClosed()) throw new Error("The popup closed before it opened.");
      if (!desktop) await prepareContext(context);
      const page = adopted?.page ?? desktop?.page ?? (await context.newPage());
      if (!desktop) opened.push(() => page.close());
      const cdp = await context.newCDPSession(page);
      await installPdfDocumentNavigation(cdp);
      // The desktop's page is already a normal browser. A popup's first request
      // precedes this override, so its Sec-CH-UA brands still name HeadlessChrome.
      if (!desktop) await presentAsChrome(cdp, host);
      if (!desktop) await recordCopies(cdp);
      page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
      page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);
      const control = new SessionControl(snapshot.automationOwner ?? null, () =>
        ServerBrowserPage.invalidateRefs(page),
      );
      let pendingFileChooserOffer = Promise.resolve();
      const tab: ServerTab = {
        threadId: ThreadId.make(snapshot.threadId),
        tabId: snapshot.tabId,
        page,
        cdp,
        frameSessions: new Map(),
        copyReads: Promise.resolve(),
        copyKeyedUntil: 0,
        createdAt: Date.now(),
        usedAt: Date.now(),
        viewers: new Set(),
        viewerAttached: null,
        consoleEntries: [],
        networkEntries: [],
        actionTimeline: [],
        control,
        agentOperating: false,
        fileChooserIntercepted: false,
        onFileChooser: (chooser) => {
          pendingFileChooserOffer = pendingFileChooserOffer
            .then(() => offerFileChooser(tab, chooser))
            .catch(constVoid);
        },
        isolatedContext,
        desktop: desktop === null ? null : { close: desktop.close },
        profileId: snapshot.profileId,
        openerTabId: adopted?.openerTabId,
        downloads: [],
        fileChooser: null,
        dialog: null,
        setting: snapshot.viewport ?? FILL_PREVIEW_VIEWPORT,
        colorScheme: "system",
        zoomFactor: 1,
        desktopViewport: null,
        desktopViewportRead: Promise.resolve(null),
        desktopViewportNext: null,
        desktopViewportStale: true,
        desktopViewportChanges: 0,
        desktopResize: Promise.withResolvers<void>(),
        desktopResizeUndrawn: false,
        loading: false,
        loadError: undefined,
        // The page a crash left behind is blank; the session still names what crashed.
        crash:
          !desktop && !adopted && snapshot.navStatus._tag === "LoadFailed"
            ? {
                url: snapshot.navStatus.url,
                code: snapshot.navStatus.code,
                description: snapshot.navStatus.description,
              }
            : undefined,
        crashedUrl,
        closing: false,
        recording: null,
        recordingStart: null,
        initialNavigation: null,
        pendingInitialRequestUrl: null,
        navigationGeneration: 0,
        stoppedGeneration: null,
        titleWatch: null,
        lastReport: null,
        abortedNavigation: null,
        captureLock: Promise.resolve(),
        capturing: 0,
      };
      if (!desktop) {
        await page.setViewportSize(fixedViewportSize(tab.setting) ?? UNATTACHED_FILL_VIEWPORT);
      }
      await applyRendering(tab, snapshot);
      if (desktop) {
        // The desktop resizes and zooms its webview itself; viewers map input with the new size.
        const remeasure = () => {
          tab.desktopViewportStale = true;
          tab.desktopViewportChanges += 1;
          if (tab.viewers.size > 0) return broadcastViewport(tab).catch(constVoid);
        };
        cdp.on("Page.frameResized", () => {
          const drawn = tab.desktopResize;
          tab.desktopResize = Promise.withResolvers();
          drawn.resolve();
          return remeasure();
        });
        // A read a navigation broke has a fresh page to measure.
        cdp.on("Page.loadEventFired", remeasure);
        // Closing a dialog resizes nothing, and the host can close it without us.
        cdp.on("Page.javascriptDialogClosed", () => {
          tab.dialog = null;
          return remeasure();
        });
        await cdp.send("Page.enable");
      }
      // Playwright's `request.frame()` throws for a request issued before its frame exists, and a
      // throw from a page listener is uncaught, so such a request is not a main-frame navigation.
      const isMainNavigation = (request: { isNavigationRequest(): boolean; frame(): unknown }) => {
        try {
          return request.isNavigationRequest() && request.frame() === page.mainFrame();
        } catch {
          return false;
        }
      };
      const navigationGenerations = new WeakMap<object, number>();
      page.on("request", (request) => {
        if (!isMainNavigation(request)) return;
        // Playwright can deliver the first request after Stop has already settled its navigation.
        const stoppedInitialRequest =
          request.url() === tab.pendingInitialRequestUrl &&
          tab.stoppedGeneration === tab.navigationGeneration;
        tab.pendingInitialRequestUrl = null;
        navigationGenerations.set(request, ++tab.navigationGeneration);
        clearAbortedNavigation(tab);
        tab.loading = true;
        tab.loadError = undefined;
        tab.crash = undefined;
        tab.crashedUrl = undefined;
        if (stoppedInitialRequest) {
          tab.stoppedGeneration = tab.navigationGeneration;
          settleStoppedNavigation(tab, tab.navigationGeneration);
          return;
        }
        report(tab, {
          _tag: "Loading",
          url: withoutDataPayload(request.url()).slice(0, PREVIEW_URL_MAX_LENGTH),
          title: "",
        });
      });
      page.on("load", () => {
        tab.pendingInitialRequestUrl = null;
        tab.loading = false;
        void reportLoaded(tab);
      });
      page.on("framenavigated", (frame) => {
        const open = tab.fileChooser;
        if (open) {
          void isFileChooserCurrent(open.chooser).then((current) => {
            if (!current && tab.fileChooser?.chooser === open.chooser) closeFileChooser(tab);
          });
        }
        // Same-document navigations (SPA routes) fire no load event.
        if (frame === page.mainFrame() && !tab.loading) void reportLoaded(tab);
        if (!desktop) void recordFrameCopies(tab, frame);
      });
      // An adopted popup's frames may have loaded before the tab listened.
      if (adopted) for (const frame of page.frames()) void recordFrameCopies(tab, frame);
      page.on("requestfailed", (request) => {
        const errorText = request.failure()?.errorText ?? "";
        pushBounded(tab.networkEntries, {
          url: withoutDataPayload(request.url()),
          method: request.method(),
          status: null,
          failed: true,
          errorText,
          timestamp: new Date().toISOString(),
        });
        if (!isMainNavigation(request)) return;
        // Newer navigations own status; untracked initial popup requests yield to any tracked navigation.
        const generation = navigationGenerations.get(request) ?? 0;
        if (generation !== tab.navigationGeneration) return;
        // An aborted navigation is usually a download; its `download` event settles the status.
        if (errorText.includes(ERR_ABORTED_DESCRIPTION)) {
          if (tab.stoppedGeneration === generation) {
            settleStoppedNavigation(tab, generation);
            return;
          }
          const url = request.url();
          const navigationGeneration = tab.navigationGeneration;
          clearAbortedNavigation(tab);
          tab.abortedNavigation = {
            url,
            generation: navigationGeneration,
            timer: setTimeout(() => {
              if (tab.abortedNavigation?.generation !== navigationGeneration) return;
              tab.abortedNavigation = null;
              if (!tab.closing) settleAbortedNavigation(tab, navigationGeneration, url, undefined);
            }, ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS),
          };
          return;
        }
        tab.loading = false;
        const { code, description } = parseNetError(errorText);
        const url = withoutDataPayload(request.url()).slice(0, PREVIEW_URL_MAX_LENGTH);
        tab.loadError = { url, code, description };
        report(tab, { _tag: "LoadFailed", url, title: "", code, description });
      });
      page.on("response", (response) => {
        pushBounded(tab.networkEntries, {
          url: withoutDataPayload(response.url()),
          method: response.request().method(),
          status: response.status(),
          failed: false,
          timestamp: new Date().toISOString(),
        });
      });
      page.on("console", (message) => {
        pushBounded(tab.consoleEntries, {
          level: message.type(),
          text: ServerBrowserPage.consoleText(message).slice(0, 2_000),
          timestamp: new Date().toISOString(),
        });
      });
      page.on("dialog", (dialog) => {
        // Closing is already decided, so an unsaved-changes guard must not keep the page open.
        if (tab.closing && dialog.type() === "beforeunload") {
          void dialog.accept().catch(constVoid);
          return;
        }
        tab.dialog = dialog;
        broadcastControl(tab);
      });
      page.on("download", (download) => void saveDownload(tab, download));
      updateFileChooserInterception(tab);
      // Popups become tabs and keep `window.opener`, so sign-in popups can report back.
      page.on("popup", (popup) => void adoptPopup(tab, popup));
      const key = tabKey(tab.threadId, tab.tabId);
      if (closedPendingTabs.delete(key)) {
        if (desktop) {
          tab.closing = true;
          await unloadDesktopPage(page).catch(constVoid);
        }
        await control.close().catch(constVoid);
        throw new ServerBrowserTabNotFoundError({ threadId: tab.threadId, tabId: tab.tabId });
      }
      page.on("close", () => dropTab(tab, true));
      page.on("crash", () => reopenCrashedTab(tab));
      tabs.set(key, tab);
      reportLiveTabs();
      // A desktop page navigates on its own and can finish loading before these listeners attach.
      if (desktop) void page.waitForLoadState("load").then(() => reportLoaded(tab), constVoid);
      // Existing desktop and popup PDFs can start loading before interception attaches.
      if (
        snapshot.navStatus._tag === "Loading" &&
        ((!adopted && !desktop) || isPdfAssetUrl(snapshot.navStatus.url))
      ) {
        tab.loading = true;
        const initialUrl = URL.parse(snapshot.navStatus.url);
        if (initialUrl) initialUrl.hash = "";
        tab.pendingInitialRequestUrl = initialUrl?.href ?? null;
        const options = { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS } as const;
        tab.initialNavigation = (
          (desktop || adopted) && page.url() === snapshot.navStatus.url
            ? page.reload(options)
            : page.goto(snapshot.navStatus.url, options)
        ).then(constVoid, (cause: unknown) => {
          throw toOperationError(cause, NAVIGATION_TIMEOUT_MS);
        });

        if (tab.control.agentId !== null) tab.control.track(tab.initialNavigation);
        else void tab.initialNavigation.catch(constVoid);
      }
      return tab;
    };

    const preparedContexts = new WeakSet<BrowserContext>();
    const prepareContext = async (context: BrowserContext) => {
      if (preparedContexts.has(context)) return;
      preparedContexts.add(context);
      await context.grantPermissions(["clipboard-write"]);
    };

    const adoptPopup = async (opener: ServerTab, popup: Page) => {
      if (opener.closing) {
        await popup.close().catch(constVoid);
        return;
      }
      const url = popup.url();

      const controller = [...opener.viewers].find(
        (viewer) => viewer.id === opener.control.controller,
      );
      await runPromise(
        openTab({
          threadId: opener.threadId,
          ...(/^https?:/i.test(url) ? { url } : {}),
          runtime: "server",
          ...(opener.profileId === undefined ? {} : { profileId: opener.profileId }),
          colorScheme: opener.colorScheme,
          ...(opener.control.agentId === null
            ? {}
            : { automationOwner: opener.control.agentId, reveal: false }),
          beforePublish: (snapshot) =>
            adoptedPages.set(tabKey(snapshot.threadId, snapshot.tabId), {
              page: popup,
              openerTabId: opener.tabId,
            }),
        }),
      ).then(
        (tab) => {
          if (opener.control.agentId === null)
            controller?.push({ _tag: "popup", tabId: tab.tabId });
        },
        async () => {
          await popup.close().catch(constVoid);
        },
      );
    };

    rt.reopenCrashedTab = reopenCrashedTab;
    rt.createTab = createTab;
    rt.adoptPopup = adoptPopup;
    rt.prepareContext = prepareContext;
  });
