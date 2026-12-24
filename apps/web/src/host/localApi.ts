import type {
  ConfirmDialogOptions,
  ContextMenuItem,
  ContextMenuSource,
  LocalApi,
} from "@exodus/contracts/host";
import { msg } from "gt-react";

import { isWebUrl } from "./desktop/webUrl";
import { requestConfirmDialog } from "./confirmDialog";
import { dismissContextMenu, showContextMenuFallback } from "./contextMenuFallback";
import { readBrowserClientSettings, writeBrowserClientSettings } from "./clientPersistenceStorage";
import { m } from "../i18n/messages";
import { getDesktopBridge, getPlatformBridge } from "../platform/platformBridge";
import { isNativeCapacitorRuntime } from "../platform/capacitorRuntime";

let cachedApi: LocalApi | undefined;

export function createLocalApi(): LocalApi {
  return {
    dialogs: {
      pickFolder: async (options) => {
        return getPlatformBridge().pickFolder(options);
      },
      confirm: async (message, options?: ConfirmDialogOptions) => {
        return requestConfirmDialog(message, options) ?? false;
      },
    },
    shell: {
      openExternal: async (url) => {
        const platformBridge = getPlatformBridge();
        if (platformBridge.isDesktop || isNativeCapacitorRuntime()) {
          const opened = await platformBridge.openExternal(url);
          if (!opened) {
            throw new Error(m(msg("Unable to open link.")));
          }
          return;
        }

        if (!isWebUrl(url)) throw new Error(m(msg("Unable to open link.")));
        window.open(url, "_blank", "noopener,noreferrer");
      },
      openSystemSettings: async (pane) => {
        const platformBridge = getPlatformBridge();
        if (!platformBridge.isDesktop) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
        const opened = await platformBridge.openSystemSettings(pane);
        if (!opened) {
          throw new Error(m(msg("Unable to open System Settings.")));
        }
      },
    },
    contextMenu: {
      show: async <T extends string>(
        items: readonly ContextMenuItem<T>[],
        position?: { x: number; y: number },
        source?: ContextMenuSource,
      ): Promise<T | null> => {
        const desktopBridge = getDesktopBridge();
        if (desktopBridge) {
          return desktopBridge.showContextMenu(items, position, source) as Promise<T | null>;
        }
        return showContextMenuFallback(items, position);
      },
      // Unlike native menus, the DOM fallback needs dismissal when underlying state disappears.
      close: async () => {
        if (!getDesktopBridge()) {
          dismissContextMenu();
        }
      },
    },
    persistence: {
      getClientSettings: async () => {
        const desktopBridge = getDesktopBridge();
        if (desktopBridge) {
          return desktopBridge.getClientSettings();
        }
        return readBrowserClientSettings();
      },
      setClientSettings: async (settings) => {
        const desktopBridge = getDesktopBridge();
        if (desktopBridge) {
          return desktopBridge.setClientSettings(settings);
        }
        writeBrowserClientSettings(settings);
      },
    },
  };
}

export function readLocalApi(): LocalApi | undefined {
  if (typeof window === "undefined") return undefined;
  if (cachedApi) return cachedApi;

  cachedApi = createLocalApi();
  return cachedApi;
}

export function openExternalUrl(url: string): void {
  const localApi = readLocalApi();
  if (localApi) {
    void localApi.shell.openExternal(url);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function ensureLocalApi(): LocalApi {
  const api = readLocalApi();
  if (!api) {
    throw new Error("Local API not found");
  }
  return api;
}
