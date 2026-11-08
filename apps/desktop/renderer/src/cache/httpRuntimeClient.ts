/**
 * Real HTTP/SSE RuntimeClient against DESKTOP-CONTRACT paths.
 * Auth: Bearer via getToken (injection / tests) or a custom fetchImpl that
 * already attaches Authorization (Electron main proxy). Token must not be
 * hard-coded; profile credential files stay out of the renderer.
 */
import type { ServerSnapshot } from "../fixtures/snapshot";
import { FIXTURE_SNAPSHOT } from "../fixtures/snapshot";
import type {
  AgentSummary,
  MessageListItem,
  MessagePageQuery,
  PostMessageInput,
  PostMessageResult,
  RoomSummary,
  RuntimeClient,
  SubscribeViewOptions,
} from "./runtimeClient";

export type HttpRuntimeClientOptions = {
  baseUrl: string;
  /** Returns Bearer for injection/tests. Prefer IPC proxy in Electron so the
   *  renderer never holds credentials; allowed for injection / node tests. */
  getToken: () => string | Promise<string>;
  /** Override fetch (tests / future IPC). Default: globalThis.fetch. */
  fetchImpl?: typeof fetch;
};

type JsonMap = Record<string, unknown>;

function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${base}${p}`;
}

function authorLabel(author: unknown): string {
  if (typeof author === "string") return author;
  if (author && typeof author === "object") {
    const a = author as { kind?: unknown; id?: unknown };
    const kind = typeof a.kind === "string" ? a.kind : "unknown";
    const id = typeof a.id === "string" ? a.id : "?";
    return `${kind}:${id}`;
  }
  return "unknown";
}

function messageBody(row: JsonMap): string {
  if (typeof row.text === "string") return row.text;
  const payload = row.payload;
  if (payload && typeof payload === "object" && payload !== null) {
    const p = payload as JsonMap;
    if (typeof p.text === "string") return p.text;
    if (typeof p.content === "string") return p.content;
  }
  return "";
}

function toAgent(row: JsonMap): AgentSummary {
  const out: AgentSummary = {
    agentId: String(row.agentId ?? ""),
    status: String(row.status ?? "active"),
    configRevision: Number(row.configRevision ?? 1),
    modelRef: String(row.modelRef ?? ""),
    displayName: String(row.displayName ?? row.name ?? row.agentId ?? ""),
    isDefault: Boolean(row.isDefault),
  };
  if (typeof row.instructions === "string") out.instructions = row.instructions;
  return out;
}

function toRoom(row: JsonMap): RoomSummary {
  return {
    roomId: String(row.roomId ?? ""),
    kind: String(row.kind ?? "dm"),
    title: String(row.title ?? row.roomId ?? ""),
    status: String(row.status ?? "active"),
  };
}

function toMessage(row: JsonMap): MessageListItem {
  const out: MessageListItem = {
    id: String(row.messageId ?? row.id ?? ""),
    roomId: String(row.roomId ?? ""),
    author: authorLabel(row.author),
    body: messageBody(row),
  };
  if (typeof row.status === "string") out.status = row.status;
  return out;
}

/** Minimal SSE frame parser for ViewHub (`id` / `event` / `data` lines). */
export function parseSseChunk(
  buffer: string,
): { frames: Array<{ id?: string; event?: string; data: string }>; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const frames: Array<{ id?: string; event?: string; data: string }> = [];
  for (const part of parts) {
    if (!part.trim() || part.startsWith(":")) continue;
    let id: string | undefined;
    let event: string | undefined;
    const dataLines: string[] = [];
    for (const line of part.split("\n")) {
      if (line.startsWith("id:")) id = line.slice(3).trim();
      else if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    const frame: { id?: string; event?: string; data: string } = { data: dataLines.join("\n") };
    if (id !== undefined) frame.id = id;
    if (event !== undefined) frame.event = event;
    frames.push(frame);
  }
  return { frames, rest };
}

export function createHttpRuntimeClient(options: HttpRuntimeClientOptions): RuntimeClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let runtimeInstanceId: string | null = null;
  let lastSeq: number | null = null;

  async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
    const token = await options.getToken();
    // Empty token: fetchImpl/bridge is expected to attach Authorization (Electron main).
    if (token && typeof token === "string") {
      return { Authorization: `Bearer ${token}`, ...extra };
    }
    return { ...extra };
  }

  async function requestJson<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const headers = await authHeaders(
      body !== undefined ? { "content-type": "application/json" } : {},
    );
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await fetchImpl(joinUrl(baseUrl, path), init);
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        parsed = { raw: text };
      }
    }
    if (!res.ok) {
      const errBody = parsed && typeof parsed === "object" ? (parsed as JsonMap) : {};
      const code = typeof errBody.error === "string" ? errBody.error : res.statusText;
      const detail = typeof errBody.detail === "string" ? errBody.detail : text.slice(0, 200);
      throw new Error(`HTTP ${res.status} ${method} ${path}: ${code} ${detail}`.trim());
    }
    return parsed as T;
  }

  function emptyUiSnapshot(agents: AgentSummary[], rooms: RoomSummary[]): ServerSnapshot {
    return {
      ...structuredClone(FIXTURE_SNAPSHOT),
      label: "假数据",
      revision: `http-${runtimeInstanceId ?? "pending"}-${lastSeq ?? 0}`,
      presence: {
        agentAvailability: agents.length > 0 ? "available" : "offline",
        serviceConnected: true,
      },
      agents: agents.map((a) => ({
        id: a.agentId,
        name: a.displayName,
        state: a.status === "archived" ? "archived" : "default",
        instructions: a.instructions ?? "",
        model: a.modelRef,
        tools: [],
        workspace: "",
        budget: "",
        historyNote: `configRevision=${a.configRevision}`,
      })),
      rooms: rooms.map((r) => ({
        id: r.roomId,
        kind: r.kind === "group" ? "group" : "private",
        title: r.title || r.roomId,
        state: "default" as const,
        recipients: [],
      })),
      messages: [],
      memoryNote: "真源：Runtime profile / biz.sqlite（HTTP 模式）。密钥不进 renderer。",
    };
  }

  const client: RuntimeClient = {
    mode: "http",

    async health() {
      // /health allows missing Bearer; prefer authenticated for fuller fields.
      try {
        const headers = await authHeaders();
        const res = await fetchImpl(joinUrl(baseUrl, "/v1/health"), { headers });
        if (!res.ok) {
          const res2 = await fetchImpl(joinUrl(baseUrl, "/health"));
          return { ok: res2.ok, service: "exodus-runtime" };
        }
        const body = (await res.json()) as JsonMap;
        const health: { ok: boolean; service?: string; writable?: boolean; stopped?: boolean } = {
          ok: true,
          service: typeof body.service === "string" ? body.service : "exodus-runtime",
        };
        if (typeof body.writable === "boolean") health.writable = body.writable;
        if (typeof body.stopped === "boolean") health.stopped = body.stopped;
        return health;
      } catch {
        return { ok: false, service: "exodus-runtime" };
      }
    },

    async fetchUiSnapshot() {
      const [agents, rooms] = await Promise.all([client.listAgents(), client.listRooms()]);
      return emptyUiSnapshot(agents, rooms);
    },

    async listAgents() {
      const body = await requestJson<{ agents: JsonMap[] }>("GET", "/v1/biz/agents");
      return (body.agents ?? []).map(toAgent);
    },

    async getAgent(agentId: string) {
      try {
        const body = await requestJson<{ agent: JsonMap }>(
          "GET",
          `/v1/biz/agents/${encodeURIComponent(agentId)}`,
        );
        return toAgent(body.agent);
      } catch (err) {
        if (err instanceof Error && /\b404\b/.test(err.message)) return null;
        throw err;
      }
    },

    async updateAgentModel(agentId, patch) {
      const body = await requestJson<{ agent: JsonMap }>(
        "PATCH",
        `/v1/biz/agents/${encodeURIComponent(agentId)}`,
        patch,
      );
      return toAgent(body.agent);
    },

    async listRooms() {
      const body = await requestJson<{ rooms: JsonMap[] }>("GET", "/v1/biz/rooms");
      return (body.rooms ?? []).map(toRoom);
    },

    async ensureRoom(input) {
      const kind =
        input.kind === "private" || input.kind === "dm"
          ? "dm"
          : input.kind === "group"
            ? "group"
            : input.kind === "peer"
              ? "peer"
              : "dm";
      const body = await requestJson<{ room: JsonMap }>("POST", "/v1/biz/rooms", {
        roomId: input.roomId,
        kind,
        title: input.title,
      });
      return toRoom(body.room);
    },

    async listMessages(roomId, page?: MessagePageQuery) {
      const qs = new URLSearchParams();
      if (page?.limit != null) qs.set("limit", String(page.limit));
      if (page?.beforeCreatedAt) qs.set("beforeCreatedAt", page.beforeCreatedAt);
      if (page?.beforeMessageId) qs.set("beforeMessageId", page.beforeMessageId);
      const q = qs.toString();
      const path = `/v1/biz/rooms/${encodeURIComponent(roomId)}/messages${q ? `?${q}` : ""}`;
      const body = await requestJson<{ items: JsonMap[] }>("GET", path);
      return (body.items ?? []).map(toMessage);
    },

    async postMessage(roomId, body: PostMessageInput): Promise<PostMessageResult> {
      const res = await requestJson<{
        outcome: "committed" | "deduped";
        requestId: string;
        messageId: string;
        roomId: string;
      }>("POST", `/v1/biz/rooms/${encodeURIComponent(roomId)}/messages`, {
        requestId: body.requestId,
        content: body.content,
        recipientAgentIds: body.recipientAgentIds,
        replyTo: body.replyTo,
        threadId: body.threadId,
        workItemId: body.workItemId,
        deliveries: body.deliveries,
      });
      return {
        outcome: res.outcome,
        requestId: res.requestId,
        messageId: res.messageId,
        roomId: res.roomId,
      };
    },

    subscribeView(options: SubscribeViewOptions): () => void {
      const ac = new AbortController();
      if (options.signal) {
        if (options.signal.aborted) ac.abort();
        else {
          options.signal.addEventListener("abort", () => ac.abort(), { once: true });
        }
      }

      const startCursor = options.cursor ?? lastSeq;
      void (async () => {
        let cursor = startCursor;
        let buf = "";
        while (!ac.signal.aborted) {
          try {
            const headers = await authHeaders();
            if (lastSeq != null && cursor == null) {
              // Last-Event-ID fallback when cursor omitted after first connect.
              headers["Last-Event-ID"] = String(lastSeq);
            }
            const qs =
              cursor != null && Number.isFinite(cursor) ? `?cursor=${encodeURIComponent(String(cursor))}` : "";
            const res = await fetchImpl(joinUrl(baseUrl, `/v1/stream${qs}`), {
              method: "GET",
              headers,
              signal: ac.signal,
            });
            if (!res.ok || !res.body) {
              await new Promise((r) => setTimeout(r, 500));
              continue;
            }
            const hdrInstance = res.headers.get("x-runtime-instance-id");
            if (hdrInstance) {
              if (runtimeInstanceId && runtimeInstanceId !== hdrInstance) {
                // New runtime instance → treat as fresh; do not mix seq.
                lastSeq = null;
                cursor = null;
                options.onGap?.({
                  hint: "refetch-snapshot",
                  runtimeInstanceId: hdrInstance,
                });
              }
              runtimeInstanceId = hdrInstance;
            }
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            buf = "";
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              const parsed = parseSseChunk(buf);
              buf = parsed.rest;
              for (const frame of parsed.frames) {
                let payload: unknown = undefined;
                if (frame.data) {
                  try {
                    payload = JSON.parse(frame.data) as unknown;
                  } catch {
                    payload = frame.data;
                  }
                }
                const type =
                  frame.event ||
                  (payload && typeof payload === "object" && payload !== null && "type" in payload
                    ? String((payload as JsonMap).type)
                    : "message");
                const seqFromId = frame.id != null ? Number(frame.id) : NaN;
                const seqFromPayload =
                  payload && typeof payload === "object" && payload !== null && "seq" in payload
                    ? Number((payload as JsonMap).seq)
                    : NaN;
                const seq = Number.isFinite(seqFromId)
                  ? seqFromId
                  : Number.isFinite(seqFromPayload)
                    ? seqFromPayload
                    : undefined;
                if (seq != null) {
                  lastSeq = seq;
                  cursor = seq;
                }
                const instanceFromPayload =
                  payload &&
                  typeof payload === "object" &&
                  payload !== null &&
                  typeof (payload as JsonMap).runtimeInstanceId === "string"
                    ? String((payload as JsonMap).runtimeInstanceId)
                    : runtimeInstanceId ?? undefined;

                if (type === "gap") {
                  const gapPayload = (payload ?? {}) as {
                    fromSeq?: number;
                    hint?: string;
                    runtimeInstanceId?: string;
                  };
                  const gapArg: { fromSeq?: number; hint?: string; runtimeInstanceId?: string } = {
                    hint: gapPayload.hint ?? "refetch-snapshot",
                  };
                  if (gapPayload.fromSeq != null) gapArg.fromSeq = gapPayload.fromSeq;
                  const rid = gapPayload.runtimeInstanceId ?? instanceFromPayload;
                  if (rid) gapArg.runtimeInstanceId = rid;
                  options.onGap?.(gapArg);
                  // After gap, caller should refetch; keep consuming but reset cursor for next reconnect.
                  cursor = null;
                }
                const ev: {
                  type: string;
                  seq?: number;
                  runtimeInstanceId?: string;
                  payload?: unknown;
                } = { type };
                if (seq != null) ev.seq = seq;
                if (instanceFromPayload) ev.runtimeInstanceId = instanceFromPayload;
                if (payload !== undefined) ev.payload = payload;
                options.onEvent(ev);
              }
            }
          } catch (err) {
            if (ac.signal.aborted) return;
            // Brief backoff then reconnect with last cursor (断≠停).
            void err;
            await new Promise((r) => setTimeout(r, 750));
          }
        }
      })();

      return () => {
        ac.abort();
      };
    },

    async stopSession(logicalSessionId: string) {
      // Session-scoped Pi cancel — never process-wide emergency stop.
      const body = await requestJson<{
        ok?: boolean;
        logicalSessionId?: string;
        cancelled?: boolean;
      }>("POST", `/v1/biz/sessions/${encodeURIComponent(logicalSessionId)}/stop`, {});
      return {
        ok: body.ok !== false,
        logicalSessionId: body.logicalSessionId ?? logicalSessionId,
      };
    },

    async applyIncrementalDemo() {
      // No demo presence patch against live runtime.
      return client.fetchUiSnapshot();
    },
  };

  return client;
}
