// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - Playwright callbacks run outside the Effect runtime.
import {
  type PreviewAutomationActionEvent,
  type PreviewAutomationConsoleEntry,
  type PreviewAutomationLoadError,
  type PreviewAutomationNetworkEntry,
  type PreviewReportProfilesInput,
  type PreviewReportStatusInput,
  type PreviewAppearancePreference,
  type PreviewViewportSetting,
} from "@exodus/contracts/workspace";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type { EncoderWindow } from "@exodus/preview-core/page";
import {
  ACTION_TIMELINE_LIMIT,
  PREVIEW_ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS,
  PREVIEW_AGENT_TAB_IDLE_MS,
  PREVIEW_AGENT_TAB_LIMIT,
  PREVIEW_HOST_CLIENT_ID,
  PREVIEW_NAVIGATION_TIMEOUT_MS,
  PREVIEW_PAGE_CLOSE_GRACE_MS,
  PREVIEW_RENDER_SCALE,
  PREVIEW_SERVER_TAB_LIMIT,
  PREVIEW_UNATTACHED_FILL_VIEWPORT,
  READ_ONLY_PREVIEW_OPERATIONS,
  asRecord,
  fixedPreviewViewportSize,
  modifiersOf,
  num,
  previewTabKey,
  previewViewportSettingsEqual,
  pushBounded,
  sleepUntil,
  type SessionControl,
} from "@exodus/preview-core/state";
import type * as Effect from "effect/Effect";
import type * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type { CDPSession, Dialog, FileChooser, Frame, Page } from "playwright-core";

export const SERVER_HOST_CLIENT_ID = PREVIEW_HOST_CLIENT_ID;
export const RENDER_SCALE = PREVIEW_RENDER_SCALE;
export const UNATTACHED_FILL_VIEWPORT = PREVIEW_UNATTACHED_FILL_VIEWPORT;
export const NAVIGATION_TIMEOUT_MS = PREVIEW_NAVIGATION_TIMEOUT_MS;
export const PAGE_CLOSE_GRACE_MS = PREVIEW_PAGE_CLOSE_GRACE_MS;
export const AGENT_TAB_LIMIT = PREVIEW_AGENT_TAB_LIMIT;
export const SERVER_TAB_LIMIT = PREVIEW_SERVER_TAB_LIMIT;
export const AGENT_TAB_IDLE_MS = PREVIEW_AGENT_TAB_IDLE_MS;
export const IDLE_SWEEP_INTERVAL = "1 minute";
export const ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS = PREVIEW_ABORTED_NAVIGATION_DOWNLOAD_WAIT_MS;
export {
  ACTION_TIMELINE_LIMIT,
  asRecord,
  modifiersOf,
  num,
  pushBounded,
  sleepUntil,
  type EncoderWindow,
};
export const READ_OPERATIONS = READ_ONLY_PREVIEW_OPERATIONS;
export const tabKey = previewTabKey;

export class ServerBrowserTabNotFoundError extends Schema.TaggedError<ServerBrowserTabNotFoundError>()(
  "ServerBrowserTabNotFoundError",
  { threadId: Schema.String, tabId: Schema.String },
) {
  override get message(): string {
    return "The server preview tab does not exist.";
  }
}

export class ServerBrowserLaunchError extends Schema.TaggedError<ServerBrowserLaunchError>()(
  "ServerBrowserLaunchError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The server preview browser could not start.";
  }
}

export const isTabNotFound = Schema.is(ServerBrowserTabNotFoundError);

export type ServerBrowserViewerOutput =
  | {
      readonly _tag: "frame";
      readonly data: Uint8Array;
      readonly ack: Effect.Effect<void>;
    }
  | { readonly _tag: "viewport"; readonly width: number; readonly height: number }
  | {
      readonly _tag: "control";
      readonly canOperate: boolean;
      readonly controller: "agent" | "you" | "another-viewer" | "unclaimed";
      readonly generation: number;
      readonly dialog: {
        readonly type: string;
        readonly message: string;
        readonly defaultValue: string;
      } | null;
    }
  | {
      readonly _tag: "inspect";
      readonly id: number;
      readonly result: unknown;
    }
  | {
      readonly _tag: "probe";
      readonly x: number;
      readonly y: number;
      readonly editable: boolean;
    }
  | { readonly _tag: "clipboard"; readonly text: string }
  | {
      readonly _tag: "pointer";
      readonly phase: "move" | "click";
      readonly x: number;
      readonly y: number;
      readonly sequence: number;
    }
  | {
      readonly _tag: "fileChooser";
      readonly id: string;
      readonly multiple: boolean;
      readonly accept: string;
    }
  | { readonly _tag: "fileChooserClosed"; readonly id: string }
  | { readonly _tag: "popup"; readonly tabId: string }
  | {
      readonly _tag: "download";
      readonly id: string;
      readonly fileName: string;
      readonly sizeBytes: number;
    }
  | { readonly _tag: "gone" }
  | { readonly _tag: "reconnect" };

export interface ServerBrowserViewer {
  readonly output: Queue.Dequeue<ServerBrowserViewerOutput>;
  readonly input: (message: unknown) => Effect.Effect<void>;
}

export type ProfileReporter = (input: PreviewReportProfilesInput) => Effect.Effect<void>;

export interface ViewerState {
  readonly id: string;
  readonly canOperate: boolean;
  readonly pressedKeys: Map<string, { key: string; code: string }>;
  readonly pressedButtons: Map<"left" | "middle" | "right", { x: number; y: number }>;
  readonly push: (output: ServerBrowserViewerOutput) => void;
  readonly pause: () => Promise<void>;
  readonly resume: () => Promise<void>;
  scrolledAt: number;

  requestedSize: { width: number; height: number; order: number } | null;
}

export interface Recording {
  readonly encoder: Page;
  readonly session: CDPSession;
  readonly startedAt: string;
  readonly framesInFlight: Set<Promise<void>>;
}

export interface ServerDownload {
  readonly id: string;
  readonly fileName: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly url: string;
  readonly completedAt: string;
}

export interface ServerTab {
  readonly threadId: ThreadId;
  readonly tabId: string;
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly frameSessions: Map<Frame, CDPSession>;
  /** Copy reads run in key order, outside the input queue. */
  copyReads: Promise<void>;
  /** When the last copy or cut key was acknowledged; the next one starts after it. */
  copyKeyedUntil: number;
  readonly createdAt: number;
  usedAt: number;
  readonly viewers: Set<ViewerState>;
  viewerAttached: PromiseWithResolvers<void> | null;
  readonly consoleEntries: Array<PreviewAutomationConsoleEntry>;
  readonly networkEntries: Array<PreviewAutomationNetworkEntry>;
  readonly actionTimeline: Array<PreviewAutomationActionEvent>;
  readonly control: SessionControl;
  agentOperating: boolean;
  fileChooserIntercepted: boolean;
  readonly onFileChooser: (chooser: FileChooser) => void;

  readonly isolatedContext: boolean;

  readonly desktop: { readonly close: () => Promise<void> } | null;
  readonly profileId: string | undefined;
  readonly openerTabId: string | undefined;

  readonly downloads: Array<ServerDownload>;
  fileChooser: {
    readonly id: string;
    readonly chooser: FileChooser;
    readonly accept: string;
    readonly offeredTo: string | null;
  } | null;
  dialog: Dialog | null;
  setting: PreviewViewportSetting;
  colorScheme: PreviewAppearancePreference;
  zoomFactor: number;
  /** Last usable CSS size measured on the desktop. */
  desktopViewport: { readonly width: number; readonly height: number } | null;
  desktopViewportRead: Promise<ServerTab["desktopViewport"]>;
  /** A read queued behind `desktopViewportRead`, shared by every caller that waits for it. */
  desktopViewportNext: Promise<ServerTab["desktopViewport"]> | null;
  /** A page resize or load since the last read started; status measures again. */
  desktopViewportStale: boolean;
  /** Counts page resizes, loads and dialog closes, so a caller can tell one landed during a read. */
  desktopViewportChanges: number;
  /** Settles at the desktop page's next main-frame resize. */
  desktopResize: PromiseWithResolvers<void>;
  /** The last resize failed undrawn, so the tab's setting is a size the page never took. */
  desktopResizeUndrawn: boolean;
  loading: boolean;
  loadError: PreviewAutomationLoadError | undefined;
  /** The renderer crash this page died of, or the one the page it replaced died of. */
  crash: PreviewAutomationLoadError | undefined;
  /** What Reload loads after a crash; the reported URL is shortened and drops data payloads. */
  crashedUrl: string | undefined;
  closing: boolean;
  recording: Recording | null;
  initialNavigation: Promise<void> | null;
  pendingInitialRequestUrl: string | null;
  navigationGeneration: number;
  stoppedGeneration: number | null;
  /** The reported title a watch in the main document's isolated world waits to change from. */
  titleWatch: { readonly contextId: number; readonly title: string } | null;
  lastReport: PreviewReportStatusInput | null;

  abortedNavigation: {
    readonly url: string;
    readonly generation: number;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null;

  recordingStart: Promise<Recording> | null;
  captureLock: Promise<void>;
  capturing: number;
}

export const viewportSettingsEqual = previewViewportSettingsEqual;
export const fixedViewportSize = fixedPreviewViewportSize;

export const awaitViewer = async (tab: ServerTab, timeoutMs: number) => {
  const attached = (tab.viewerAttached ??= Promise.withResolvers());
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    attached.promise,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, timeoutMs));
    }),
  ]);
  clearTimeout(timer);
};
