/**
 * RuntimeClient over Electron preload call surface (no token in renderer).
 * Falls back path: createHttpRuntimeClient({ baseUrl, getToken }) for tests.
 */
import { createHttpRuntimeClient, parseSseChunk } from "./httpRuntimeClient";
import type { RuntimeClient, SubscribeViewOptions } from "./runtimeClient";

export type DesktopRuntimeBridgeApi = {
  getConnection: () => Promise<{ baseUrl: string; profileConfigured?: boolean } | null>;
  request: (args: {
    method?: string;
    path: string;
    body?: string | null;
    headers?: Record<string, string>;
  }) => Promise<{
    ok: boolean;
    status: number;
    bodyText: string;
    headers: Record<string, string>;
  }>;
  subscribeView: (args: {
    subscriptionId: string;
    cursor?: number | null;
  }) => Promise<{ ok: boolean; detail?: string }>;
  unsubscribeView: (subscriptionId: string) => Promise<{ ok: boolean }>;
  onViewChunk: (cb: (payload: { subscriptionId: string; raw: string }) => void) => () => void;
  onViewMeta: (
    cb: (payload: {
      subscriptionId: string;
      runtimeInstanceId: string | null;
      status: number;
    }) => void,
  ) => () => void;
  onViewError: (
    cb: (payload: { subscriptionId: string; status?: number; detail?: string }) => void,
  ) => () => void;
};

function joinPath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/**
 * Build an HTTP RuntimeClient whose fetch goes through main (Bearer attached there).
 * SSE uses preload subscribeView + chunk events (token never enters renderer).
 */
export function createBridgeHttpRuntimeClient(
  bridge: DesktopRuntimeBridgeApi,
  baseUrl: string,
): RuntimeClient {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url, baseUrl);
    // Only allow loopback runtime paths through the bridge.
    const path = `${u.pathname}${u.search}`;
    const method = (init?.method ?? "GET").toUpperCase();
    let body: string | null = null;
    if (init?.body != null) {
      body = typeof init.body === "string" ? init.body : String(init.body);
    }
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => {
        // Strip any client-supplied Authorization — main owns Bearer.
        if (k.toLowerCase() !== "authorization") headers[k] = v;
      });
    }
    const result = await bridge.request({ method, path: joinPath(path), body, headers });
    return new Response(result.bodyText, {
      status: result.status,
      headers: result.headers,
    });
  };

  // getToken is unused when all traffic uses fetchImpl that already auth'd —
  // still required by factory; throw if somehow called for a direct URL.
  const client = createHttpRuntimeClient({
    baseUrl,
    getToken: async () => {
      throw new Error("bridge client must not read token in renderer");
    },
    fetchImpl,
  });

  // Override subscribeView to use IPC stream (fetch stream body can't cross IPC).
  return {
    ...client,
    mode: "http",
    subscribeView(options: SubscribeViewOptions): () => void {
      const subscriptionId = `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      let buf = "";
      let runtimeInstanceId: string | null = null;
      let lastSeq: number | null = options.cursor ?? null;
      let stopped = false;

      const unChunk = bridge.onViewChunk((payload) => {
        if (payload.subscriptionId !== subscriptionId || stopped) return;
        buf += payload.raw;
        const parsed = parseSseChunk(buf);
        buf = parsed.rest;
        for (const frame of parsed.frames) {
          let data: unknown = undefined;
          if (frame.data) {
            try {
              data = JSON.parse(frame.data) as unknown;
            } catch {
              data = frame.data;
            }
          }
          const type =
            frame.event ||
            (data && typeof data === "object" && data !== null && "type" in data
              ? String((data as { type: unknown }).type)
              : "message");
          const seqFromId = frame.id != null ? Number(frame.id) : NaN;
          const seq =
            Number.isFinite(seqFromId)
              ? seqFromId
              : data && typeof data === "object" && data !== null && "seq" in data
                ? Number((data as { seq: unknown }).seq)
                : undefined;
          if (seq != null && Number.isFinite(seq)) lastSeq = seq;
          if (type === "gap") {
            const gap = (data ?? {}) as {
              fromSeq?: number;
              hint?: string;
              runtimeInstanceId?: string;
            };
            const gapArg: { fromSeq?: number; hint?: string; runtimeInstanceId?: string } = {
              hint: gap.hint ?? "refetch-snapshot",
            };
            if (gap.fromSeq != null) gapArg.fromSeq = gap.fromSeq;
            const rid = gap.runtimeInstanceId ?? runtimeInstanceId ?? undefined;
            if (rid) gapArg.runtimeInstanceId = rid;
            options.onGap?.(gapArg);
          }
          const ev: {
            type: string;
            seq?: number;
            runtimeInstanceId?: string;
            payload?: unknown;
          } = { type };
          if (seq != null && Number.isFinite(seq)) ev.seq = seq;
          if (runtimeInstanceId) ev.runtimeInstanceId = runtimeInstanceId;
          if (data !== undefined) ev.payload = data;
          options.onEvent(ev);
        }
      });

      const unMeta = bridge.onViewMeta((payload) => {
        if (payload.subscriptionId !== subscriptionId) return;
        if (payload.runtimeInstanceId) {
          if (runtimeInstanceId && runtimeInstanceId !== payload.runtimeInstanceId) {
            options.onGap?.({
              hint: "refetch-snapshot",
              runtimeInstanceId: payload.runtimeInstanceId,
            });
            lastSeq = null;
          }
          runtimeInstanceId = payload.runtimeInstanceId;
        }
      });

      const unErr = bridge.onViewError((payload) => {
        if (payload.subscriptionId !== subscriptionId || stopped) return;
        // Reconnect with cursor (断≠停).
        void bridge.subscribeView({ subscriptionId, cursor: lastSeq });
      });

      void bridge.subscribeView({ subscriptionId, cursor: options.cursor ?? lastSeq });

      const onAbort = (): void => {
        stopped = true;
        void bridge.unsubscribeView(subscriptionId);
        unChunk();
        unMeta();
        unErr();
      };
      if (options.signal) {
        if (options.signal.aborted) onAbort();
        else options.signal.addEventListener("abort", onAbort, { once: true });
      }

      return () => {
        onAbort();
      };
    },
  };
}
