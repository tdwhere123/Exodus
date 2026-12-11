// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - Playwright callbacks run outside the Effect runtime.
import type { PreviewAutomationUploadInput } from "@exodus/contracts/workspace";
import { constVoid } from "effect/Function";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { Download, FileChooser } from "playwright-core";

import { PreviewHostOperationError } from "@exodus/preview-core/host";
import { withoutDataPayload } from "@exodus/preview-core/page";
import { PREVIEW_URL_MAX_LENGTH } from "@exodus/preview-core/state";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";
import {
  NAVIGATION_TIMEOUT_MS,
  tabKey,
  type ServerBrowserViewerOutput,
  type ServerDownload,
  type ServerTab,
} from "./host/ServerBrowserTab.ts";
import type { ServerBrowserRuntime } from "./host/ServerBrowserRuntime.ts";

const DOWNLOAD_LIMIT = 20;
const DOWNLOAD_MAX_BYTES = 1024 * 1024 * 1024;

class ServerBrowserDownloadsCleanupError extends Schema.TaggedError<ServerBrowserDownloadsCleanupError>()(
  "ServerBrowserDownloadsCleanupError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The server preview could not clear earlier downloads.";
  }
}

export const installDownloads: (rt: ServerBrowserRuntime) => Effect.Effect<void, never, never> =
  Effect.fn("installDownloads")(function* (rt: ServerBrowserRuntime) {
    const tabs = rt.tabs;
    const config = rt.config;
    const runFork = rt.runFork;
    const clearAbortedNavigation = ((
      ...args: Parameters<ServerBrowserRuntime["clearAbortedNavigation"]>
    ) => rt.clearAbortedNavigation(...args)) as ServerBrowserRuntime["clearAbortedNavigation"];
    const settleAbortedNavigation = ((
      ...args: Parameters<ServerBrowserRuntime["settleAbortedNavigation"]>
    ) => rt.settleAbortedNavigation(...args)) as ServerBrowserRuntime["settleAbortedNavigation"];

    const downloadsRoot = NodePath.join(config.stateDir, "server-browser", "downloads");
    yield* Effect.tryPromise({
      try: () => NodeFSP.rm(downloadsRoot, { recursive: true, force: true }),
      catch: (cause) => new ServerBrowserDownloadsCleanupError({ cause }),
    }).pipe(
      Effect.catch((error: ServerBrowserDownloadsCleanupError) =>
        Effect.logWarning("server preview could not clear earlier downloads", { cause: error }),
      ),
    );
    // Tab ids are opaque server strings; hashing keeps them out of the path.
    const downloadDir = (tab: ServerTab) =>
      NodePath.join(
        downloadsRoot,
        NodeCrypto.createHash("sha256").update(tabKey(tab.threadId, tab.tabId)).digest("hex"),
      );

    const saveDownload = async (tab: ServerTab, download: Download) => {
      const id = NodeCrypto.randomUUID();
      const path = NodePath.join(downloadDir(tab), id);
      const navigation =
        download.url() === tab.abortedNavigation?.url ? tab.abortedNavigation.generation : null;
      if (navigation !== null) clearAbortedNavigation(tab);
      let offered: { readonly id: string; readonly fileName: string } | undefined;
      try {
        if (await download.failure()) return;
        await NodeFSP.mkdir(downloadDir(tab), { recursive: true, mode: 0o700 });
        // mkdir leaves the mode of a folder that already exists, such as one an older build made.
        await NodeFSP.chmod(downloadDir(tab), 0o700);
        await download.saveAs(path);
        // saveAs copies with the process umask; a download should stay readable by its owner only.
        await NodeFSP.chmod(path, 0o600);
        const { size } = await NodeFSP.stat(path);
        if (tab.closing || size > DOWNLOAD_MAX_BYTES) {
          await NodeFSP.rm(path, { force: true });
          return;
        }
        const saved: ServerDownload = {
          id,
          fileName: download.suggestedFilename().slice(0, 255) || "download",
          path,
          sizeBytes: size,
          url: withoutDataPayload(download.url()).slice(0, PREVIEW_URL_MAX_LENGTH),
          completedAt: new Date().toISOString(),
        };
        tab.downloads.push(saved);
        for (const evicted of tab.downloads.splice(0, tab.downloads.length - DOWNLOAD_LIMIT)) {
          await NodeFSP.rm(evicted.path, { force: true }).catch(constVoid);
        }
        offered = { id, fileName: saved.fileName };
        const shownInTab =
          navigation === tab.navigationGeneration && tab.page.url() === "about:blank";
        if (shownInTab) return;
        const controller = [...tab.viewers].find((viewer) => viewer.id === tab.control.controller);
        controller?.push({
          _tag: "download",
          id,
          fileName: saved.fileName,
          sizeBytes: saved.sizeBytes,
        });
      } catch (cause) {
        await NodeFSP.rm(path, { force: true }).catch(constVoid);
        runFork(Effect.logWarning("server preview download failed", { cause }));
      } finally {
        if (navigation !== null && !tab.closing) {
          settleAbortedNavigation(tab, navigation, download.url(), offered);
        }
        // saveAs copies the artifact; cached profile contexts otherwise retain the original.
        await download.delete().catch(constVoid);
      }
    };

    const fileChooserMessage = (tab: ServerTab): ServerBrowserViewerOutput | null =>
      tab.fileChooser
        ? {
            _tag: "fileChooser",
            id: tab.fileChooser.id,
            multiple: tab.fileChooser.chooser.isMultiple(),
            accept: tab.fileChooser.accept,
          }
        : null;

    // Not isConnected: upload helpers often click an input never added to the page. The handle's
    // context is destroyed with its document, so a replaced document rejects.
    const isFileChooserCurrent = (chooser: FileChooser) =>
      chooser
        .element()
        .evaluate(
          (element) =>
            element.ownerDocument === (globalThis as unknown as { document: unknown }).document,
        )
        .catch(() => false);

    const offerFileChooser = async (tab: ServerTab, chooser: FileChooser) => {
      const previous = tab.fileChooser;
      const accept =
        (await chooser
          .element()
          .getAttribute("accept")
          .catch(() => null)) ?? "";
      if (!(await isFileChooserCurrent(chooser))) return;
      if (previous) closeFileChooser(tab);
      tab.fileChooser = {
        id: NodeCrypto.randomUUID(),
        chooser,
        accept: accept.slice(0, 1024),
        offeredTo: null,
      };
      pushFileChooser(tab);
    };

    const pushFileChooser = (tab: ServerTab) => {
      const open = tab.fileChooser;
      const controller = [...tab.viewers].find((viewer) => viewer.id === tab.control.controller);
      if (!open || !controller) return;
      if (open.offeredTo !== controller.id) {
        tab.fileChooser = { ...open, id: NodeCrypto.randomUUID(), offeredTo: controller.id };
        if (open.offeredTo !== null)
          for (const viewer of tab.viewers) viewer.push({ _tag: "fileChooserClosed", id: open.id });
      }
      const message = fileChooserMessage(tab);
      if (message) controller.push(message);
    };

    const closeFileChooser = (tab: ServerTab) => {
      const open = tab.fileChooser;
      if (!open) return;
      tab.fileChooser = null;
      for (const viewer of tab.viewers) viewer.push({ _tag: "fileChooserClosed", id: open.id });
    };

    const setChooserFiles = async (
      input: Parameters<ServerBrowserRuntime["answerFileChooser"]>[0],
    ) => {
      const tab = tabs.get(tabKey(input.threadId, input.tabId));
      const open = tab?.fileChooser;
      if (
        !tab ||
        !open ||
        open.id !== input.chooserId ||
        open.offeredTo === null ||
        open.offeredTo !== tab.control.controller
      )
        return false;
      if (input.files.length > 0) {
        await open.chooser.setFiles(
          open.chooser.isMultiple() ? [...input.files] : input.files.slice(0, 1),
        );
      }
      if (tab.fileChooser === open) closeFileChooser(tab);
      return true;
    };
    const uploadFiles = async (tab: ServerTab, input: PreviewAutomationUploadInput) => {
      const relative = input.paths.find((path) => !NodePath.isAbsolute(path));
      if (relative !== undefined)
        throw new PreviewHostOperationError({
          tag: "PreviewAutomationExecutionError",
          message: `Upload paths must be absolute: ${relative}`,
        });
      if (await ServerBrowserPage.setInputFiles(tab.page, input)) return undefined;
      const open = tab.fileChooser;
      if (!open)
        throw new PreviewHostOperationError({
          tag: "PreviewAutomationExecutionError",
          message:
            "No file picker is open. Click the page's upload control first, or pass the file input's locator.",
        });
      if (input.paths.length > 1 && !open.chooser.isMultiple())
        throw new PreviewHostOperationError({
          tag: "PreviewAutomationExecutionError",
          message: "This file picker accepts one file.",
        });
      if (input.paths.length > 0)
        await open.chooser.setFiles([...input.paths], {
          timeout: input.timeoutMs ?? NAVIGATION_TIMEOUT_MS,
        });
      if (tab.fileChooser === open) closeFileChooser(tab);
      return undefined;
    };

    const answerFileChooser: ServerBrowserRuntime["answerFileChooser"] = (input) =>
      Effect.promise(() => setChooserFiles(input).catch(() => false));

    const openDownload: ServerBrowserRuntime["openDownload"] = (input) =>
      Effect.sync(() => {
        const download = tabs
          .get(tabKey(input.threadId, input.tabId))
          ?.downloads.find((candidate) => candidate.id === input.downloadId);
        return download === undefined
          ? Option.none()
          : Option.some({ path: download.path, fileName: download.fileName });
      });

    rt.downloadDir = downloadDir;
    rt.saveDownload = saveDownload;
    rt.offerFileChooser = offerFileChooser;
    rt.pushFileChooser = pushFileChooser;
    rt.closeFileChooser = closeFileChooser;
    rt.isFileChooserCurrent = isFileChooserCurrent;
    rt.uploadFiles = uploadFiles;
    rt.answerFileChooser = answerFileChooser;
    rt.openDownload = openDownload;
  });
