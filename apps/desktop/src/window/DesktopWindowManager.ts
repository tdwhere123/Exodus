import * as HostProcess from "@exodus/shared/HostProcess";
import * as Electron from "electron";
import { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";

export type DisplayBounds = Pick<Electron.Rectangle, "x" | "y" | "width" | "height">;

const SAVED_BOUNDS_EDGE_TOLERANCE_PX = 1;

function windowFitsWithinDisplay(
  windowBounds: DesktopAppSettings.DesktopWindowBounds,
  displayBounds: DisplayBounds,
): boolean {
  const tolerance = SAVED_BOUNDS_EDGE_TOLERANCE_PX;
  return (
    windowBounds.x >= displayBounds.x - tolerance &&
    windowBounds.y >= displayBounds.y - tolerance &&
    windowBounds.x + windowBounds.width <= displayBounds.x + displayBounds.width + tolerance &&
    windowBounds.y + windowBounds.height <= displayBounds.y + displayBounds.height + tolerance
  );
}

function overlapArea(left: DisplayBounds, right: DisplayBounds): number {
  const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function displayMatching(
  bounds: DisplayBounds,
  displays: readonly DisplayBounds[],
): DisplayBounds | undefined {
  let match: DisplayBounds | undefined;
  let matchArea = 0;
  for (const display of displays) {
    const area = overlapArea(bounds, display);
    if (area > matchArea) {
      match = display;
      matchArea = area;
    }
  }
  return match;
}

// Normal bounds of a maximized window can sit on, or straddle into, another display than the window.
export function normalBoundsOnWindowDisplay(
  normalBounds: DisplayBounds,
  windowBounds: DisplayBounds,
  displays: readonly DisplayBounds[],
): DisplayBounds {
  const target = displayMatching(windowBounds, displays);
  if (target === undefined || windowFitsWithinDisplay(normalBounds, target)) {
    return normalBounds;
  }
  const source = displayMatching(normalBounds, displays) ?? target;
  const width = Math.min(normalBounds.width, target.width);
  const height = Math.min(normalBounds.height, target.height);
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
  return {
    x: clamp(target.x + normalBounds.x - source.x, target.x, target.x + target.width - width),
    y: clamp(target.y + normalBounds.y - source.y, target.y, target.y + target.height - height),
    width,
    height,
  };
}

export function windowBoundsEqual(
  left: DesktopAppSettings.DesktopWindowBounds,
  right: DesktopAppSettings.DesktopWindowBounds,
): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

export function resolveInitialMainWindowBounds(
  persistedBounds: DesktopAppSettings.DesktopWindowBounds | null,
  displays: readonly DisplayBounds[],
): DesktopAppSettings.DesktopWindowBounds | typeof DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE {
  if (
    persistedBounds !== null &&
    displays.some((display) => windowFitsWithinDisplay(persistedBounds, display))
  ) {
    return persistedBounds;
  }
  return DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE;
}

export type ShellWindowRole = "space" | "popout" | "quick-composer";

export interface ShellBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ShellWindowRecord {
  readonly id: number;
  readonly webContentsId: number;
  readonly role: ShellWindowRole;
  readonly spaceId: string | null;
  readonly resource: string | null;
  readonly bounds: ShellBounds | null;
  readonly displayId: number | null;
  readonly alwaysOnTop: boolean;
}

export interface ShellWindowRequest {
  readonly role: ShellWindowRole;
  readonly spaceId: string | null;
  readonly resource: string | null;
  readonly primary: boolean;
  readonly auxiliary: boolean;
  readonly alwaysOnTop: boolean;
  readonly center: boolean;
  readonly bounds: ShellBounds | null;
}

export const primaryShellRequest = {
  role: "space",
  spaceId: null,
  resource: null,
  primary: true,
  auxiliary: false,
  alwaysOnTop: false,
  center: false,
  bounds: null,
} as const satisfies ShellWindowRequest;

export interface ResidencePolicy {
  readonly trayEnabled: boolean;
  readonly trayReady: boolean;
  readonly closeToTray: boolean;
  readonly shortcut: string | null;
  readonly shortcutTarget: "quick-composer" | "main";
  readonly autoHideQuickComposer: boolean;
  readonly localEnvironmentOnStartup: boolean;
}

export const DEFAULT_RESIDENCE: ResidencePolicy = {
  trayEnabled: true,
  trayReady: false,
  closeToTray: true,
  shortcut: "CommandOrControl+Shift+Space",
  shortcutTarget: "quick-composer",
  autoHideQuickComposer: true,
  localEnvironmentOnStartup: true,
};

export interface ShellCatalog {
  readonly open: (record: ShellWindowRecord) => void;
  readonly close: (id: number) => ShellWindowRecord | null;
  readonly rememberBounds: (id: number, bounds: ShellBounds, displayId: number | null) => void;
  readonly record: (id: number) => ShellWindowRecord | null;
  readonly records: () => readonly ShellWindowRecord[];
  readonly focus: (id: number) => ShellWindowRecord | null;
  readonly focusedId: () => number | null;
  readonly residence: () => ResidencePolicy;
  readonly setResidence: (patch: Partial<ResidencePolicy>) => ResidencePolicy;
}

export function createShellCatalog(
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
): ShellCatalog {
  const records = new Map<number, ShellWindowRecord>();
  let focusedId: number | null = null;
  // Closing the last ordinary window on Windows and Linux only leaves the app resident when opted in.
  let residence =
    platform === "win32" || platform === "linux"
      ? { ...DEFAULT_RESIDENCE, closeToTray: false }
      : DEFAULT_RESIDENCE;
  return {
    open: (record) => {
      records.set(record.id, record);
      focusedId = record.id;
    },
    close: (id) => {
      const record = records.get(id) ?? null;
      records.delete(id);
      if (focusedId === id)
        focusedId = chooseNextSpaceWindow([...records.values()], id)?.id ?? null;
      return record;
    },
    rememberBounds: (id, bounds, displayId) => {
      const record = records.get(id);
      if (!record) return;
      records.set(id, { ...record, bounds, displayId });
    },
    record: (id) => records.get(id) ?? null,
    records: () => [...records.values()],
    focus: (id) => {
      const record = records.get(id);
      if (!record) return null;
      focusedId = id;
      return record;
    },
    focusedId: () => focusedId,
    residence: () => residence,
    setResidence: (patch) => {
      residence = { ...residence, ...patch };
      return residence;
    },
  };
}

const processCatalog = createShellCatalog();
const liveWindows = new Map<number, Electron.BrowserWindow>();
const mergingPopouts = new Map<string, number>();

export function shellCatalog(): ShellCatalog {
  return processCatalog;
}

export function attachLiveShellWindow(
  window: Electron.BrowserWindow,
  input: {
    readonly role: ShellWindowRole;
    readonly spaceId: string | null;
    readonly resource: string | null;
    readonly alwaysOnTop: boolean;
  },
): void {
  if (typeof window.id !== "number" || typeof window.webContents?.id !== "number") return;
  liveWindows.set(window.id, window);
  processCatalog.open({
    id: window.id,
    webContentsId: window.webContents.id,
    role: input.role,
    spaceId: input.spaceId,
    resource: input.resource,
    bounds: null,
    displayId: null,
    alwaysOnTop: input.alwaysOnTop,
  });
}

export function detachLiveShellWindow(id: number): void {
  const record = processCatalog.record(id);
  if (record?.resource && mergingPopouts.get(record.resource) === record.webContentsId)
    mergingPopouts.delete(record.resource);
  liveWindows.delete(id);
  processCatalog.close(id);
}

export function nextLiveSpaceWindow(closedId: number | null): Electron.BrowserWindow | null {
  if (closedId === null) return null;
  const next = chooseNextSpaceWindow(processCatalog.records(), closedId);
  if (!next) return null;
  const window = liveWindows.get(next.id);
  if (!window || window.isDestroyed()) return null;
  return window;
}

function liveShellWindowByWebContents(webContentsId: number): Electron.BrowserWindow | null {
  for (const window of liveWindows.values()) {
    if (!window.isDestroyed() && window.webContents.id === webContentsId) return window;
  }
  return null;
}

function liveShellWindowByRole(role: ShellWindowRole): Electron.BrowserWindow | null {
  for (const record of processCatalog.records()) {
    if (record.role !== role) continue;
    const window = liveWindows.get(record.id);
    if (window && !window.isDestroyed()) return window;
  }
  return null;
}

export function shellRecordByWebContents(webContentsId: number): ShellWindowRecord | null {
  return processCatalog.records().find((record) => record.webContentsId === webContentsId) ?? null;
}

export function chooseNextSpaceWindow(
  records: readonly ShellWindowRecord[],
  closedId: number,
): ShellWindowRecord | null {
  return records.find((record) => record.id !== closedId && record.role === "space") ?? null;
}

export function offsetSpaceBounds(base: ShellBounds, index: number): ShellBounds {
  return {
    x: base.x + 28 * index,
    y: base.y + 28 * index,
    width: base.width,
    height: base.height,
  };
}

export function spaceShellRequest(spaceId: string, bounds: ShellBounds | null): ShellWindowRequest {
  return {
    role: "space",
    spaceId,
    resource: null,
    primary: false,
    auxiliary: false,
    alwaysOnTop: false,
    center: bounds === null,
    bounds,
  };
}

export function popoutShellRequest(resource: string): ShellWindowRequest {
  return {
    role: "popout",
    spaceId: null,
    resource,
    primary: false,
    auxiliary: true,
    alwaysOnTop: false,
    center: true,
    bounds: { x: 0, y: 0, width: 960, height: 720 },
  };
}

export function quickComposerShellRequest(): ShellWindowRequest {
  return {
    role: "quick-composer",
    spaceId: null,
    resource: null,
    primary: false,
    auxiliary: true,
    alwaysOnTop: true,
    center: true,
    bounds: { x: 0, y: 0, width: 480, height: 320 },
  };
}

export function resolveSecondaryWindowBounds(
  request: ShellWindowRequest,
  saved: DesktopAppSettings.DesktopShellPreferences | undefined,
  displays: readonly DisplayBounds[],
) {
  const bounds = saved?.[request.role] ?? (request.center ? null : request.bounds);
  if (bounds && displays.some((display) => windowFitsWithinDisplay(bounds, display))) return bounds;
  const fallback = request.bounds ?? DesktopAppSettings.DEFAULT_MAIN_WINDOW_SIZE;
  return { width: fallback.width, height: fallback.height, center: true };
}

export function persistableWindowBounds(role: ShellWindowRole, bounds: DisplayBounds) {
  const rounded = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  };
  return role === "quick-composer"
    ? rounded.width >= 320 && rounded.height >= 200
      ? rounded
      : null
    : DesktopAppSettings.normalizeMainWindowBounds(rounded);
}

export function shellWindowUrl(applicationUrl: string, request: ShellWindowRequest): string {
  if (request.primary && request.role === "space" && request.spaceId === null) {
    return applicationUrl;
  }
  const url = new URL(applicationUrl);
  url.searchParams.set(
    "windowMode",
    request.role === "quick-composer" ? "quick-composer" : request.role,
  );
  if (request.role === "space" && request.spaceId) url.searchParams.set("spaceId", request.spaceId);
  if (request.role === "popout" && request.resource) {
    url.searchParams.set("resource", request.resource);
  }
  return url.href;
}

export function shellWindowsShareRendererOrigin(left: string, right: string): boolean {
  try {
    const leftUrl = new URL(left);
    const rightUrl = new URL(right);
    return (
      leftUrl.protocol === rightUrl.protocol &&
      leftUrl.host === rightUrl.host &&
      leftUrl.host !== ""
    );
  } catch {
    return false;
  }
}

/** Drafts stay keyed by conversation on the shared renderer origin, never by window id. */
export function conversationDraftKey(conversationId: string): string {
  return `conversation:${conversationId}`;
}

export type PopoutResourceDecision =
  | { readonly ok: true; readonly resource: string }
  | { readonly ok: false; readonly reason: "device" | "invalid" };

const decodeResourceRef = Schema.decodeUnknownOption(ResourceRef);

function isDeviceResource(value: unknown): boolean {
  return typeof value === "object" && value !== null && "kind" in value && value.kind === "device";
}

export function parsePopoutResource(raw: string): PopoutResourceDecision {
  if (raw.length === 0 || raw.length > 8_000) return { ok: false, reason: "invalid" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (isDeviceResource(parsed)) return { ok: false, reason: "device" };
  const decoded = decodeResourceRef(parsed);
  if (Option.isNone(decoded) || decoded.value.kind === "device") {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, resource: JSON.stringify(decoded.value) };
}

const MERGE_PREFIX = "merge-resource:";

export function mergeResourceAction(resource: string): string {
  return `${MERGE_PREFIX}${encodeURIComponent(resource)}`;
}

export function resourceFromMergeAction(action: string): string | null {
  if (!action.startsWith(MERGE_PREFIX)) return null;
  try {
    return decodeURIComponent(action.slice(MERGE_PREFIX.length));
  } catch {
    return null;
  }
}

export type LastWindowClose = "quit" | "reside" | "stay";

export function decideLastWindowClose(input: {
  readonly platform: NodeJS.Platform;
  readonly quitting: boolean;
  readonly closeToTray: boolean;
  readonly trayReady: boolean;
}): LastWindowClose {
  if (input.quitting) return "stay";
  if (input.closeToTray && input.trayReady) return "reside";
  if (input.platform === "darwin") return "stay";
  return "quit";
}

export interface ShellWindowPresence {
  readonly role: ShellWindowRole;
  readonly destroyed: boolean;
  readonly visible: boolean;
  readonly minimized: boolean;
}

/** A hidden quick composer is not a window the user can get back to from the taskbar. */
export function shellWindowHoldsProcess(window: ShellWindowPresence): boolean {
  if (window.destroyed) return false;
  if (window.visible || window.minimized) return true;
  return window.role !== "quick-composer";
}

export function summonShortcutEnabled(shortcut: string | null): boolean {
  return shortcut !== null && shortcut.trim() !== "";
}

export function hiddenQuickComposerShouldClose(input: {
  readonly platform: NodeJS.Platform;
  readonly quitting: boolean;
  readonly closeToTray: boolean;
  readonly trayReady: boolean;
  readonly shortcut: string | null;
  readonly windows: readonly ShellWindowPresence[];
}): boolean {
  if (input.windows.some(shellWindowHoldsProcess)) return false;
  const hiddenQuickComposer = input.windows.some(
    (window) => !window.destroyed && window.role === "quick-composer" && !window.visible,
  );
  if (!hiddenQuickComposer) return false;
  if (decideLastWindowClose(input) !== "quit") return false;
  // In Windows the global shortcut is not an implicit opt-in to running after Close.
  return input.platform === "win32" || !summonShortcutEnabled(input.shortcut);
}

function readShellPresence(
  window: Electron.BrowserWindow,
  role: ShellWindowRole,
  closedByCaller: boolean,
): ShellWindowPresence {
  let destroyed = closedByCaller;
  if (!destroyed && typeof window.isDestroyed === "function") {
    try {
      destroyed = window.isDestroyed();
    } catch {
      destroyed = true;
    }
  }
  if (destroyed) return { role, destroyed: true, visible: false, minimized: false };
  let visible = false;
  let minimized = false;
  try {
    visible = window.isVisible();
  } catch {
    visible = false;
  }
  try {
    minimized = typeof window.isMinimized === "function" && window.isMinimized();
  } catch {
    minimized = false;
  }
  return { role, destroyed: false, visible, minimized };
}

let releasingHiddenQuickComposer = false;
let onQuickComposerHidden: (() => void) | null = null;

export function bindQuickComposerHidden(handler: (() => void) | null): void {
  onQuickComposerHidden = handler;
}

export function releaseUnattendedQuickComposer(input: {
  readonly platform: NodeJS.Platform;
  readonly quitting: boolean;
  readonly closedWindowId?: number | null;
}): boolean {
  if (releasingHiddenQuickComposer) return false;
  releasingHiddenQuickComposer = true;
  try {
    const residence = processCatalog.residence();
    const closedWindowId = input.closedWindowId ?? null;
    const entries: Array<{
      readonly window: Electron.BrowserWindow;
      readonly presence: ShellWindowPresence;
    }> = [];
    for (const [id, window] of liveWindows) {
      const record = processCatalog.record(id);
      if (!record) continue;
      entries.push({
        window,
        presence: readShellPresence(window, record.role, id === closedWindowId),
      });
    }
    if (
      !hiddenQuickComposerShouldClose({
        platform: input.platform,
        quitting: input.quitting,
        closeToTray: residence.closeToTray,
        trayReady: residence.trayReady,
        shortcut: residence.shortcut,
        windows: entries.map((entry) => entry.presence),
      })
    ) {
      return false;
    }
    let closed = false;
    for (const entry of entries) {
      if (
        entry.presence.destroyed ||
        entry.presence.role !== "quick-composer" ||
        entry.presence.visible
      ) {
        continue;
      }
      try {
        entry.window.close();
        closed = true;
      } catch {
        // The window can already be closing.
      }
    }
    return closed;
  } finally {
    releasingHiddenQuickComposer = false;
  }
}

export type SummonShortcutStatus = "disabled" | "registered" | "conflict";

export function applySummonShortcut(input: {
  readonly previous: string | null;
  readonly next: string | null;
  readonly register: (accelerator: string, onFire: () => void) => boolean;
  readonly unregister: (accelerator: string) => void;
  readonly onFire: () => void;
}): { readonly accelerator: string | null; readonly status: SummonShortcutStatus } {
  const restorePrevious = (): {
    readonly accelerator: string | null;
    readonly status: SummonShortcutStatus;
  } => {
    if (input.previous) {
      try {
        if (input.register(input.previous, input.onFire)) {
          return { accelerator: input.previous, status: "conflict" };
        }
      } catch {
        // Fall through when the previous shortcut can no longer be reclaimed.
      }
    }
    return { accelerator: null, status: "conflict" };
  };

  if (input.next === null || input.next.trim() === "") {
    try {
      if (input.previous) input.unregister(input.previous);
    } catch {
      // Best-effort cleanup when disabling the shortcut.
    }
    return { accelerator: null, status: "disabled" };
  }

  if (input.next.length > 64) {
    return input.previous
      ? { accelerator: input.previous, status: "conflict" }
      : { accelerator: null, status: "disabled" };
  }

  try {
    if (input.previous) input.unregister(input.previous);
    if (!input.register(input.next, input.onFire)) {
      return restorePrevious();
    }
    return { accelerator: input.next, status: "registered" };
  } catch {
    return restorePrevious();
  }
}

export interface ShellHost {
  readonly openSpace: (spaceId: string) => void;
  readonly openPopout: (resource: string) => void;
  readonly focusQuickComposer: () => void;
  readonly hideQuickComposer: () => void;
  readonly mergePopout: (senderWebContentsId: number) => boolean;
  readonly replayMerges: (senderWebContentsId: number) => boolean;
  readonly acceptMerge: (senderWebContentsId: number, resource: string) => boolean;
  readonly setLocalEnvironmentEnabled: (enabled: boolean) => void;
  readonly quit: () => void;
  readonly revealMain: () => void;
}

let host: ShellHost | null = null;

export function bindShellHost(next: ShellHost): void {
  host = next;
}

export function pinShellWindow(window: Electron.BrowserWindow): void {
  if (typeof window.setAlwaysOnTop !== "function") return;
  // macOS Spaces and Windows always-on-top levels are NOT_VERIFIED on this host.
  try {
    window.setAlwaysOnTop(true);
  } catch {
    // The window still opens when the platform rejects the topmost level.
  }
}

export function rememberLiveWindowBounds(window: Electron.BrowserWindow): void {
  if (typeof window.id !== "number" || window.isDestroyed()) return;
  let bounds: Electron.Rectangle;
  try {
    bounds = window.getBounds();
  } catch {
    return;
  }
  // Electron reports DIP bounds. Per-monitor Windows DPI is NOT_VERIFIED without that host.
  let displayId: number | null = null;
  try {
    displayId = Electron.screen.getDisplayMatching(bounds).id;
  } catch {
    displayId = null;
  }
  processCatalog.rememberBounds(
    window.id,
    {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    },
    displayId,
  );
}

export function installShellHost(deps: {
  readonly openWindow: (request: ShellWindowRequest) => void;
  readonly revealMain: () => void;
  readonly dispatchMerge: (action: string) => void;
  readonly setLocalEnvironmentEnabled: (enabled: boolean) => void;
  readonly quit: () => void;
}): void {
  bindShellHost({
    openSpace: (spaceId) => {
      const records = processCatalog.records();
      const base = records.find((record) => record.bounds)?.bounds ?? null;
      deps.openWindow(
        spaceShellRequest(spaceId, base ? offsetSpaceBounds(base, records.length) : null),
      );
    },
    openPopout: (resource) => {
      const parsed = parsePopoutResource(resource);
      if (!parsed.ok) return;
      deps.openWindow(popoutShellRequest(parsed.resource));
    },
    focusQuickComposer: () => {
      const existing = liveShellWindowByRole("quick-composer");
      if (existing) {
        if (existing.isMinimized()) existing.restore();
        existing.show();
        existing.focus();
        return;
      }
      deps.openWindow(quickComposerShellRequest());
    },
    hideQuickComposer: () => {
      if (!processCatalog.residence().autoHideQuickComposer) return;
      const existing = liveShellWindowByRole("quick-composer");
      if (!existing || existing.isDestroyed()) return;
      try {
        existing.hide();
      } catch {
        // A failed hide leaves the window visible, and the quit check keeps it.
      }
      // Hiding does not emit closed. Recompute while this window may now be the last one.
      onQuickComposerHidden?.();
    },
    mergePopout: (senderWebContentsId) => {
      const record = shellRecordByWebContents(senderWebContentsId);
      if (!record || record.role !== "popout" || record.resource === null) return false;
      const pending = mergingPopouts.get(record.resource);
      if (pending !== undefined && pending !== senderWebContentsId) return false;
      mergingPopouts.set(record.resource, senderWebContentsId);
      deps.dispatchMerge(mergeResourceAction(record.resource));
      return true;
    },
    replayMerges: (senderWebContentsId) => {
      if (liveShellWindowByRole("space")?.webContents.id !== senderWebContentsId) return false;
      for (const resource of mergingPopouts.keys())
        deps.dispatchMerge(mergeResourceAction(resource));
      return true;
    },
    acceptMerge: (senderWebContentsId, resource) => {
      if (liveShellWindowByRole("space")?.webContents.id !== senderWebContentsId) return false;
      const source = mergingPopouts.get(resource);
      if (source === undefined) return false;
      mergingPopouts.delete(resource);
      liveShellWindowByWebContents(source)?.close();
      return true;
    },
    setLocalEnvironmentEnabled: deps.setLocalEnvironmentEnabled,
    quit: () => deps.quit(),
    revealMain: () => deps.revealMain(),
  });
}

export function shellHost(): ShellHost | null {
  return host;
}
