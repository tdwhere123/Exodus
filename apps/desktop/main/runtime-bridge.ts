/**
 * Main-process Runtime bridge: holds local-auth Bearer + baseUrl.
 * Renderer talks through IPC call surface only — never receives vault paths
 * or durable secret material. Loopback local-auth token stays in main;
 * authorizedFetch attaches Authorization here.
 */
import { BrowserWindow, ipcMain } from "electron";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { readRuntimeAuthChannel } from "./auth-channel.js";

export type RuntimeBridgeConfig = {
  /** e.g. http://127.0.0.1:7420 — from env or discovered ready line */
  baseUrl: string | null;
  /** Absolute path to profile dir (contains local-auth.json) */
  profileDir: string | null;
};

let config: RuntimeBridgeConfig = {
  baseUrl: process.env.EXODUS_RUNTIME_BASE_URL?.trim() || null,
  profileDir: process.env.EXODUS_PROFILE_DIR?.trim() || null,
};

const streamAborts = new Map<string, AbortController>();

function tokenPathFromProfile(profileDir: string): string {
  return path.join(profileDir, "local-auth.json");
}

function readToken(): string | null {
  if (!config.profileDir) return null;
  const tokenPath = tokenPathFromProfile(config.profileDir);
  const channel = readRuntimeAuthChannel(tokenPath);
  return channel?.token ?? null;
}

export function setRuntimeBridgeConfig(patch: Partial<RuntimeBridgeConfig>): void {
  config = { ...config, ...patch };
}

export function getRuntimeBridgeConfig(): RuntimeBridgeConfig {
  return { ...config };
}

type RequestArgs = {
  method?: string;
  path: string;
  body?: string | null;
  headers?: Record<string, string>;
};

async function authorizedFetch(args: RequestArgs): Promise<{
  ok: boolean;
  status: number;
  bodyText: string;
  headers: Record<string, string>;
}> {
  if (!config.baseUrl) {
    return { ok: false, status: 503, bodyText: '{"error":"NO_RUNTIME"}', headers: {} };
  }
  const token = readToken();
  if (!token) {
    return { ok: false, status: 401, bodyText: '{"error":"NO_TOKEN"}', headers: {} };
  }
  const method = (args.method ?? "GET").toUpperCase();
  const url = new URL(args.path.replace(/^\//, ""), config.baseUrl.endsWith("/")
    ? config.baseUrl
    : `${config.baseUrl}/`);
  // Client/renderer Authorization (empty or otherwise) must never override main Bearer.
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(args.headers ?? {})) {
    if (k.toLowerCase() === "authorization") continue;
    headers[k] = v;
  }
  headers.Authorization = `Bearer ${token}`;
  const init: RequestInit = { method, headers };
  if (args.body != null && method !== "GET" && method !== "HEAD") {
    init.body = args.body;
  }
  const res = await fetch(url, init);
  const bodyText = await res.text();
  const outHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  return { ok: res.ok, status: res.status, bodyText, headers: outHeaders };
}

/**
 * Register IPC handlers once. Forward SSE frames to the given window.
 */
export function registerRuntimeBridgeIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle("runtime:getConnection", async () => {
    if (!config.baseUrl) return null;
    // Non-secret connection facts only.
    return {
      baseUrl: config.baseUrl,
      profileConfigured: Boolean(config.profileDir && existsSync(tokenPathFromProfile(config.profileDir))),
    };
  });

  ipcMain.handle("runtime:request", async (_evt, args: RequestArgs) => {
    return authorizedFetch(args);
  });

  ipcMain.handle(
    "runtime:subscribeView",
    async (evt, args: { subscriptionId: string; cursor?: number | null }) => {
      const win = BrowserWindow.fromWebContents(evt.sender) ?? getWindow();
      if (!win || !config.baseUrl) {
        return { ok: false as const, detail: "no window or baseUrl" };
      }
      const token = readToken();
      if (!token) return { ok: false as const, detail: "no token" };

      const prev = streamAborts.get(args.subscriptionId);
      if (prev) prev.abort();
      const ac = new AbortController();
      streamAborts.set(args.subscriptionId, ac);

      const qs =
        args.cursor != null && Number.isFinite(args.cursor)
          ? `?cursor=${encodeURIComponent(String(args.cursor))}`
          : "";
      const url = new URL(
        `v1/stream${qs}`,
        config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`,
      );

      void (async () => {
        try {
          const res = await fetch(url, {
            method: "GET",
            headers: { Authorization: `Bearer ${token}` },
            signal: ac.signal,
          });
          const instanceId = res.headers.get("x-runtime-instance-id");
          if (!win.isDestroyed()) {
            win.webContents.send("runtime:view-meta", {
              subscriptionId: args.subscriptionId,
              runtimeInstanceId: instanceId,
              status: res.status,
            });
          }
          if (!res.ok || !res.body) {
            if (!win.isDestroyed()) {
              win.webContents.send("runtime:view-error", {
                subscriptionId: args.subscriptionId,
                status: res.status,
              });
            }
            return;
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const parts = buf.split("\n\n");
            buf = parts.pop() ?? "";
            for (const part of parts) {
              if (!part.trim() || part.startsWith(":")) continue;
              if (!win.isDestroyed()) {
                win.webContents.send("runtime:view-chunk", {
                  subscriptionId: args.subscriptionId,
                  raw: part + "\n\n",
                });
              }
            }
          }
        } catch (err) {
          if (ac.signal.aborted) return;
          if (!win.isDestroyed()) {
            win.webContents.send("runtime:view-error", {
              subscriptionId: args.subscriptionId,
              detail: err instanceof Error ? err.message : String(err),
            });
          }
        } finally {
          streamAborts.delete(args.subscriptionId);
        }
      })();

      return { ok: true as const };
    },
  );

  ipcMain.handle("runtime:unsubscribeView", async (_evt, subscriptionId: string) => {
    const ac = streamAborts.get(subscriptionId);
    if (ac) {
      ac.abort();
      streamAborts.delete(subscriptionId);
    }
    return { ok: true as const };
  });
}

/** Optional: resolve baseUrl from a ready file written by a launcher. */
export function tryLoadRuntimeUrlFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    const text = readFileSync(filePath, "utf8").trim();
    if (/^https?:\/\/127\.0\.0\.1(?::\d+)?/i.test(text)) return text.replace(/\/+$/, "");
    return null;
  } catch {
    return null;
  }
}
