import type {
  DesktopAppBranding,
  DesktopBridge,
  DesktopEnvironmentBootstrap,
  DesktopTheme,
  PickFolderOptions,
  QuitShortcutHintEvent,
  SystemSettingsPane,
} from "@exodus/contracts/host";
export type PlatformTarget = "desktop" | "mobile" | "web";

export interface PlatformCapabilities {
  readonly isDesktop: boolean;
  readonly isMobile: boolean;
  readonly isWeb: boolean;
  readonly hasNativeDialogs: boolean;
  readonly hasNativeWindowControls: boolean;
  readonly hasNativeContextMenu: boolean;
  readonly hasNativeUpdates: boolean;
  readonly hasSshProvisioning: boolean;
  readonly hasAppleSpeech: boolean;
  readonly hasNativePreview: boolean;
  readonly hasSystemSettings: boolean;
}

export interface PlatformBridge {
  readonly target: PlatformTarget;
  readonly isDesktop: boolean;
  readonly isMobile: boolean;
  readonly capabilities: PlatformCapabilities;
  /** Returns the Electron preload DesktopBridge on desktop, or undefined on web/mobile. */
  getDesktopBridge(): DesktopBridge | undefined;
  getClientPlatform(): string | null;
  getAppBranding(): DesktopAppBranding | null;
  getLocalEnvironmentEnabled(): boolean;
  getLocalEnvironmentBootstraps(): ReadonlyArray<DesktopEnvironmentBootstrap>;
  getPreferredSystemLanguages(): ReadonlyArray<string>;
  getHostEnvironmentId(): Promise<string | null>;
  openExternal(url: string): Promise<boolean>;
  openSystemSettings(pane: SystemSettingsPane): Promise<boolean>;
  pickFolder(options?: PickFolderOptions): Promise<string | null>;
  setTheme(theme: DesktopTheme): Promise<void>;
  onMenuAction(listener: (action: string) => void): () => void;
  onQuitShortcut(listener: (hint: QuitShortcutHintEvent) => void): () => void;
}
