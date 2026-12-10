import type {
  BrowserRecordingFrameRate,
  PreviewAutomationDialogInput,
  PreviewAutomationNavigateInput,
  PreviewAutomationRequest,
  PreviewAutomationStatus,
  PreviewAutomationUploadInput,
  PreviewClearProfileError,
  PreviewError,
  PreviewEvent,
  PreviewNavStatus,
  PreviewSessionSnapshot,
  PreviewViewportSetting,
} from "@exodus/contracts/workspace";
import type { AgentScopeShape } from "@exodus/shared/AgentScope";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type {
  BrowserContext,
  CDPSession,
  Download,
  FileChooser,
  Frame,
  Page,
} from "playwright-core";

import type * as ServerConfig from "../../../../platform/config/ServerConfig.ts";
import type * as ServerEnvironment from "../../../../host/connection/endpoints/ServerEnvironment.ts";
import type * as PreviewAutomationBroker from "../../session/PreviewAutomationBroker.ts";
import type { PreviewHostOperationError } from "@exodus/preview-core/host";
import type * as PreviewManager from "../../session/Manager.ts";
import type * as ServerBrowserPage from "../ServerBrowserPage.ts";
import type * as DesktopBrowserChannel from "../DesktopBrowserChannel.ts";
import type * as PreviewBrowser from "../PreviewBrowser.ts";
import type { ServerBrowserContexts } from "../ServerBrowserContexts.ts";
import type {
  ProfileReporter,
  Recording,
  ServerBrowserLaunchError,
  ServerBrowserTabNotFoundError,
  ServerBrowserViewer,
  ServerTab,
  ViewerState,
} from "./ServerBrowserTab.ts";

export type ServerBrowserManager = PreviewManager.PreviewManager["Service"];

export interface ServerBrowserServices {
  readonly config: ServerConfig.ServerConfig["Service"];
  readonly host: { readonly platform: NodeJS.Platform; readonly arch: string };
  readonly manager: ServerBrowserManager;
  readonly broker: PreviewAutomationBroker.PreviewAutomationBroker["Service"];
  readonly environment: ServerEnvironment.ServerEnvironment["Service"];
  readonly previewBrowser: PreviewBrowser.PreviewBrowser["Service"];
  readonly desktopChannel: DesktopBrowserChannel.DesktopBrowserChannel["Service"];
  readonly agentScope: AgentScopeShape;
  readonly runFork: ReturnType<typeof Effect.runForkWith<never>>;
  readonly runPromise: ReturnType<typeof Effect.runPromiseWith<never>>;
  readonly runSyncExit: ReturnType<typeof Effect.runSyncExitWith<never>>;
  readonly setupCommand: string;
  readonly contexts: ServerBrowserContexts;
}

export class ServerBrowserRuntime {
  readonly tabs = new Map<string, ServerTab>();
  readonly pendingTabs = new Map<
    string,
    { readonly agentId: string | null; promise?: Promise<ServerTab> }
  >();
  readonly closedPendingTabs = new Set<string>();
  readonly adoptedPages = new Map<string, { readonly page: Page; readonly openerTabId: string }>();
  readonly closedSessions = new Set<string>();
  hostConnectionId: string | null = null;
  viewerResizeOrder = 0;
  recordingFrameRate: BrowserRecordingFrameRate;
  readonly config: ServerBrowserServices["config"];
  readonly host: ServerBrowserServices["host"];
  readonly manager: ServerBrowserManager;
  readonly broker: ServerBrowserServices["broker"];
  readonly environment: ServerBrowserServices["environment"];
  readonly previewBrowser: ServerBrowserServices["previewBrowser"];
  readonly desktopChannel: ServerBrowserServices["desktopChannel"];
  readonly agentScope: AgentScopeShape;
  readonly runFork: ServerBrowserServices["runFork"];
  readonly runPromise: ServerBrowserServices["runPromise"];
  readonly runSyncExit: ServerBrowserServices["runSyncExit"];
  readonly setupCommand: string;
  readonly contexts: ServerBrowserContexts;

  constructor(services: ServerBrowserServices & { recordingFrameRate: BrowserRecordingFrameRate }) {
    this.config = services.config;
    this.host = services.host;
    this.manager = services.manager;
    this.broker = services.broker;
    this.environment = services.environment;
    this.previewBrowser = services.previewBrowser;
    this.desktopChannel = services.desktopChannel;
    this.agentScope = services.agentScope;
    this.runFork = services.runFork;
    this.runPromise = services.runPromise;
    this.runSyncExit = services.runSyncExit;
    this.setupCommand = services.setupCommand;
    this.contexts = services.contexts;
    this.recordingFrameRate = services.recordingFrameRate;
  }

  declare report: (tab: ServerTab, navStatus: PreviewNavStatus) => void;
  declare reportLoaded: (tab: ServerTab) => Promise<void>;
  declare reportLiveTabs: () => void;
  declare layoutSize: (tab: ServerTab) => Promise<{ width: number; height: number } | null>;
  declare measureDesktopViewport: (tab: ServerTab) => Promise<ServerTab["desktopViewport"]>;
  declare applyZoom: (tab: ServerTab) => Promise<void>;
  declare broadcastViewport: (tab: ServerTab) => Promise<void>;
  declare applySetting: (tab: ServerTab, setting: PreviewViewportSetting) => Promise<void>;
  declare applyRendering: (tab: ServerTab, snapshot: PreviewSessionSnapshot) => Promise<void>;
  declare loadErrorOf: (
    tab: ServerTab,
  ) => import("@exodus/contracts/workspace").PreviewAutomationLoadError | undefined;
  declare assertNavigationSucceeded: (tab: ServerTab) => void;
  declare statusWithTitle: (
    tab: ServerTab | undefined,
    agentSessionId?: string,
  ) => Promise<PreviewAutomationStatus>;
  declare resolveNavigationUrl: (input: PreviewAutomationNavigateInput) => string;
  declare leaveBusyPage: (tab: ServerTab, cdp: CDPSession, budgetMs?: number) => Promise<void>;
  declare navigate: (
    tab: ServerTab,
    url: string,
    readiness: "load" | "domContentLoaded" | "none",
    timeout: number,
  ) => Promise<void>;
  declare desktopStatusViewport: (tab: ServerTab) => Promise<ServerTab["desktopViewport"]>;

  declare reopenCrashedTab: (tab: ServerTab) => Promise<void>;
  declare createTab: (snapshot: PreviewSessionSnapshot, crashedUrl?: string) => Promise<ServerTab>;
  declare adoptPopup: (opener: ServerTab, popup: Page) => Promise<void>;
  declare prepareContext: (context: BrowserContext) => Promise<void>;
  declare recordCopies: (cdp: CDPSession) => Promise<void>;
  declare recordFrameCopies: (tab: ServerTab, frame: Frame) => Promise<void>;
  declare takeCopiedText: (
    tab: ServerTab,
    since: number,
    until: number,
  ) => Promise<string | undefined>;

  declare dropTab: (tab: ServerTab, closeSession: boolean, reopening?: boolean) => void;
  declare sessionOpen: (tab: ServerTab) => boolean;
  declare ensureTab: (snapshot: PreviewSessionSnapshot) => Promise<ServerTab>;
  declare findTab: (
    threadId: string,
    tabId: string,
  ) => Effect.Effect<ServerTab, ServerBrowserTabNotFoundError | ServerBrowserLaunchError, never>;
  declare openTab: (
    input: Parameters<ServerBrowserManager["open"]>[0],
    options?: { readonly reclaimIdleSlot?: boolean },
  ) => Effect.Effect<ServerTab, PreviewError | PreviewHostOperationError, never>;
  declare isVisible: (tab: ServerTab) => boolean;
  declare latestThreadTab: (threadId: string, agentSessionId?: string) => ServerTab | undefined;
  declare tabOwner: (tab: ServerTab) => "human" | "agent" | "unclaimed";
  declare closeIdleAgentTabs: () => void;
  declare broadcastControl: (tab: ServerTab) => void;
  declare dialogStatus: (tab: ServerTab) => {
    readonly type: string;
    readonly message: string;
    readonly defaultValue: string;
  } | null;
  declare updateFileChooserInterception: (tab: ServerTab) => void;
  declare resolveDialog: (tab: ServerTab, input: PreviewAutomationDialogInput) => Promise<void>;
  declare clearAbortedNavigation: (tab: ServerTab) => void;
  declare settleStoppedNavigation: (tab: ServerTab, generation: number) => void;
  declare settleAbortedNavigation: (
    tab: ServerTab,
    generation: number,
    url: string,
    offered: { readonly id: string; readonly fileName: string } | undefined,
  ) => void;
  declare mirrorManagerEvent: (event: PreviewEvent) => Effect.Effect<void, never, never>;

  declare downloadDir: (tab: ServerTab) => string;
  declare saveDownload: (tab: ServerTab, download: Download) => Promise<void>;
  declare offerFileChooser: (tab: ServerTab, chooser: FileChooser) => Promise<void>;
  declare pushFileChooser: (tab: ServerTab) => void;
  declare closeFileChooser: (tab: ServerTab) => void;
  declare isFileChooserCurrent: (chooser: FileChooser) => Promise<boolean>;
  declare uploadFiles: (tab: ServerTab, input: PreviewAutomationUploadInput) => Promise<unknown>;
  declare answerFileChooser: (input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly chooserId: string;
    readonly files: ReadonlyArray<{
      readonly name: string;
      readonly mimeType: string;
      readonly buffer: Buffer;
    }>;
  }) => Effect.Effect<boolean, never, never>;
  declare openDownload: (input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly downloadId: string;
  }) => Effect.Effect<
    import("effect/Option").Option<{ readonly path: string; readonly fileName: string }>,
    never,
    never
  >;

  declare releaseViewerInput: (viewer: ViewerState, session: CDPSession) => Promise<void>;
  declare dispatchViewerInput: (
    tab: ServerTab,
    session: CDPSession,
    viewer: ViewerState,
    raw: unknown,
  ) => Promise<(() => Promise<void>) | void>;
  declare recordAction: <A>(tab: ServerTab, action: string, run: () => Promise<A>) => Promise<A>;
  declare requireTab: (request: PreviewAutomationRequest) => Promise<ServerTab>;
  declare markUsed: (request: PreviewAutomationRequest) => void;
  declare handleRequest: (
    connectionId: string,
    request: PreviewAutomationRequest,
  ) => Effect.Effect<void, never, never>;

  declare withCaptureLock: <A>(tab: ServerTab, operation: () => Promise<A>) => Promise<A>;
  declare startRecording: (tab: ServerTab) => Promise<Recording>;
  declare withScreencastsPaused: <A>(tab: ServerTab, capture: () => Promise<A>) => Promise<A>;
  declare stopRecording: (tab: ServerTab) => Promise<unknown>;
  declare pointerFor: (tab: ServerTab) => ServerBrowserPage.PointerReporter;
  declare attachViewer: (input: {
    readonly threadId: string;
    readonly tabId: string;
    readonly maxWidth: number;
    readonly maxHeight: number;
    readonly quality: number;
    readonly canOperate: boolean;
  }) => Effect.Effect<
    ServerBrowserViewer,
    ServerBrowserTabNotFoundError | ServerBrowserLaunchError,
    Scope.Scope
  >;

  declare profileReporter: Effect.Effect<ProfileReporter, never, Scope.Scope>;
  declare profileStatus: () => Pick<PreviewAutomationStatus, "profiles" | "defaultProfileId"> &
    Record<string, unknown>;
  declare resolveOpenProfile: (requested: string | undefined) => string | undefined;
  declare clearProfile: (profileId: string) => Effect.Effect<void, PreviewClearProfileError, never>;
}
