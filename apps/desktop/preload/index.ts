import { contextBridge, ipcRenderer } from "electron";

/**
 * Preload call surface for Runtime — no secret store, no filesystem, no raw credential field.
 * Main attaches Authorization. Renderer uses request/subscribe APIs only.
 */
contextBridge.exposeInMainWorld("exodusDesktop", {
  version: "0.0.0",
  runtime: {
    getConnection: (): Promise<{ baseUrl: string; profileConfigured: boolean } | null> =>
      ipcRenderer.invoke("runtime:getConnection"),
    request: (args: {
      method?: string;
      path: string;
      body?: string | null;
      headers?: Record<string, string>;
    }): Promise<{
      ok: boolean;
      status: number;
      bodyText: string;
      headers: Record<string, string>;
    }> => ipcRenderer.invoke("runtime:request", args),
    subscribeView: (args: {
      subscriptionId: string;
      cursor?: number | null;
    }): Promise<{ ok: boolean; detail?: string }> =>
      ipcRenderer.invoke("runtime:subscribeView", args),
    unsubscribeView: (subscriptionId: string): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke("runtime:unsubscribeView", subscriptionId),
    onViewChunk: (cb: (payload: { subscriptionId: string; raw: string }) => void): (() => void) => {
      const listener = (_: unknown, payload: { subscriptionId: string; raw: string }): void => {
        cb(payload);
      };
      ipcRenderer.on("runtime:view-chunk", listener);
      return () => ipcRenderer.removeListener("runtime:view-chunk", listener);
    },
    onViewMeta: (
      cb: (payload: {
        subscriptionId: string;
        runtimeInstanceId: string | null;
        status: number;
      }) => void,
    ): (() => void) => {
      const listener = (
        _: unknown,
        payload: { subscriptionId: string; runtimeInstanceId: string | null; status: number },
      ): void => {
        cb(payload);
      };
      ipcRenderer.on("runtime:view-meta", listener);
      return () => ipcRenderer.removeListener("runtime:view-meta", listener);
    },
    onViewError: (
      cb: (payload: { subscriptionId: string; status?: number; detail?: string }) => void,
    ): (() => void) => {
      const listener = (
        _: unknown,
        payload: { subscriptionId: string; status?: number; detail?: string },
      ): void => {
        cb(payload);
      };
      ipcRenderer.on("runtime:view-error", listener);
      return () => ipcRenderer.removeListener("runtime:view-error", listener);
    },
  },
});
