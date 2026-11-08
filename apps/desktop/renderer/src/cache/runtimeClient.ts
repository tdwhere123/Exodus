/**
 * Desktop → Runtime adapter surface (frozen paths in evidence DESKTOP-CONTRACT).
 * Default remains fixture mock until `{baseUrl, getToken}` (or Electron bridge) is injected.
 * Do not invent top-level rooms/agents HTTP aliases outside /v1/biz/*.
 */
import {
  type MockAgent,
  type MockMessage,
  type MockRoom,
  type ServerSnapshot,
} from "../fixtures/snapshot";
import {
  applyIncrementalDemo,
  enqueuePendingSend,
  fetchMessages,
  fetchSnapshot,
} from "./mockApi";
import { createHttpRuntimeClient, type HttpRuntimeClientOptions } from "./httpRuntimeClient";
import {
  createBridgeHttpRuntimeClient,
  type DesktopRuntimeBridgeApi,
} from "./bridgeRuntimeClient";

/** Agent row minimal set from DESKTOP-CONTRACT §1 (aligned with AgentRecord). */
export type AgentSummary = {
  agentId: string;
  status: string;
  configRevision: number;
  modelRef: string;
  displayName: string;
  isDefault: boolean;
  instructions?: string;
};

export type RoomSummary = {
  roomId: string;
  kind: string;
  title: string;
  status: string;
};

export type MessageListItem = {
  id: string;
  roomId: string;
  author: string;
  body: string;
  quote?: string;
  attachment?: string;
  status?: string;
};

export type PostMessageInput = {
  requestId: string;
  content: string;
  recipientAgentIds?: string[];
  replyTo?: string | null;
  threadId?: string | null;
  workItemId?: string | null;
  deliveries?: Array<{ logicalSessionId: string; deliveryId?: string }>;
};

export type PostMessageResult = {
  outcome: "committed" | "deduped" | "pending-local";
  requestId: string;
  messageId: string;
  roomId: string;
};

export type MessagePageQuery = {
  limit?: number;
  beforeCreatedAt?: string;
  beforeMessageId?: string;
};

export type ViewEventHandler = (event: {
  type: string;
  seq?: number;
  runtimeInstanceId?: string;
  payload?: unknown;
}) => void;

export type SubscribeViewOptions = {
  cursor?: number | null;
  onEvent: ViewEventHandler;
  onGap?: (gap: { fromSeq?: number; hint?: string; runtimeInstanceId?: string }) => void;
  signal?: AbortSignal;
};

/**
 * Connection facts for HTTP client (injection / tests).
 * DESKTOP-CONTRACT §0: Bearer stays in main; preload exposes non-secret APIs.
 * Do not hard-code tokens in source.
 */
export type RuntimeConnection = {
  baseUrl: string;
  getToken: () => string | Promise<string>;
};

export type RuntimeClient = {
  readonly mode: "mock" | "http";
  health(): Promise<{ ok: boolean; service?: string; writable?: boolean; stopped?: boolean }>;
  /** Shell projection — mock fixtures or synthesized from /v1/biz list endpoints. */
  fetchUiSnapshot(): Promise<ServerSnapshot>;
  listAgents(): Promise<AgentSummary[]>;
  getAgent(agentId: string): Promise<AgentSummary | null>;
  updateAgentModel(
    agentId: string,
    patch: { modelRef?: string; instructions?: string; ifMatchRevision?: number },
  ): Promise<AgentSummary>;
  listRooms(): Promise<RoomSummary[]>;
  ensureRoom(input: { roomId: string; kind: string; title?: string }): Promise<RoomSummary>;
  listMessages(roomId: string, page?: MessagePageQuery): Promise<MessageListItem[]>;
  postMessage(roomId: string, body: PostMessageInput): Promise<PostMessageResult>;
  subscribeView(options: SubscribeViewOptions): () => void;
  stopSession(logicalSessionId: string): Promise<{ ok: boolean; logicalSessionId: string }>;
  /** Demo-only presence patch; HTTP no-ops to live snapshot. */
  applyIncrementalDemo(
    patch: Partial<Pick<ServerSnapshot, "presence">>,
  ): Promise<ServerSnapshot>;
};

function agentFromMock(a: MockAgent, index: number): AgentSummary {
  return {
    agentId: a.id,
    status: a.state,
    configRevision: 1,
    modelRef: a.model,
    displayName: a.name,
    isDefault: index === 0,
    instructions: a.instructions,
  };
}

function roomFromMock(r: MockRoom): RoomSummary {
  return {
    roomId: r.id,
    kind: r.kind,
    title: r.title,
    status: r.state,
  };
}

function messageFromMock(m: MockMessage): MessageListItem {
  const out: MessageListItem = {
    id: m.id,
    roomId: m.roomId,
    author: m.author,
    body: m.body,
  };
  if (m.quote !== undefined) out.quote = m.quote;
  if (m.attachment !== undefined) out.attachment = m.attachment;
  if (m.status !== undefined) out.status = m.status;
  return out;
}

/** Fixture-backed client — kept for review-only / no-injection path. */
export function createMockRuntimeClient(): RuntimeClient {
  return {
    mode: "mock",
    async health() {
      return { ok: true, service: "exodus-runtime-mock", writable: true, stopped: false };
    },
    fetchUiSnapshot: fetchSnapshot,
    async listAgents() {
      const snap = await fetchSnapshot();
      return snap.agents.map(agentFromMock);
    },
    async getAgent(agentId: string) {
      const agents = await this.listAgents();
      return agents.find((a) => a.agentId === agentId) ?? null;
    },
    async updateAgentModel(agentId, patch) {
      const current = await this.getAgent(agentId);
      if (!current) {
        throw new Error(`agent not found: ${agentId}`);
      }
      const next: AgentSummary = {
        ...current,
        modelRef: patch.modelRef ?? current.modelRef,
        configRevision: current.configRevision + 1,
      };
      const instructions = patch.instructions ?? current.instructions;
      if (instructions !== undefined) next.instructions = instructions;
      return next;
    },
    async listRooms() {
      const snap = await fetchSnapshot();
      return snap.rooms.map(roomFromMock);
    },
    async ensureRoom(input) {
      const rooms = await this.listRooms();
      const existing = rooms.find((r) => r.roomId === input.roomId);
      if (existing) return existing;
      return {
        roomId: input.roomId,
        kind: input.kind,
        title: input.title ?? input.roomId,
        status: "default",
      };
    },
    async listMessages(roomId, _page) {
      const rows = await fetchMessages(roomId);
      return rows.map(messageFromMock);
    },
    async postMessage(roomId, body) {
      const { clientId } = await enqueuePendingSend(roomId, body.content);
      return {
        outcome: "pending-local",
        requestId: body.requestId,
        messageId: clientId,
        roomId,
      };
    },
    subscribeView(options) {
      void options;
      return () => undefined;
    },
    async stopSession(logicalSessionId) {
      return { ok: true, logicalSessionId };
    },
    applyIncrementalDemo,
  };
}

let active: RuntimeClient = createMockRuntimeClient();

export function getRuntimeClient(): RuntimeClient {
  return active;
}

export function setRuntimeClient(client: RuntimeClient): void {
  active = client;
}

export function resetRuntimeClientToMock(): void {
  active = createMockRuntimeClient();
}

/** Real HTTP/SSE client — paths frozen in DESKTOP-CONTRACT. */
export function createHttpRuntimeClientFromConnection(
  connection: RuntimeConnection,
  extras?: Pick<HttpRuntimeClientOptions, "fetchImpl">,
): RuntimeClient {
  const opts: HttpRuntimeClientOptions = {
    baseUrl: connection.baseUrl,
    getToken: connection.getToken,
  };
  if (extras?.fetchImpl) opts.fetchImpl = extras.fetchImpl;
  return createHttpRuntimeClient(opts);
}

export { createHttpRuntimeClient, parseSseChunk } from "./httpRuntimeClient";
export type { HttpRuntimeClientOptions } from "./httpRuntimeClient";
export { createBridgeHttpRuntimeClient } from "./bridgeRuntimeClient";
export type { DesktopRuntimeBridgeApi } from "./bridgeRuntimeClient";

export type ExodusDesktopBridge = {
  version?: string;
  runtime?: DesktopRuntimeBridgeApi;
};

declare global {
  interface Window {
    exodusDesktop?: ExodusDesktopBridge;
    /** Test / manual injection without Electron (token via closure; never commit secrets). */
    __EXODUS_RUNTIME__?: RuntimeConnection;
  }
}

/**
 * Prefer window.__EXODUS_RUNTIME__ (node/browser injection), then Electron preload bridge.
 * Returns null → caller keeps mock (must keep mock banner visible).
 */
export async function tryCreateInjectedHttpClient(): Promise<RuntimeClient | null> {
  const injected =
    typeof window !== "undefined" ? window.__EXODUS_RUNTIME__ : undefined;
  if (injected?.baseUrl && typeof injected.getToken === "function") {
    return createHttpRuntimeClientFromConnection(injected);
  }
  const bridge =
    typeof window !== "undefined" ? window.exodusDesktop?.runtime : undefined;
  if (!bridge?.getConnection || !bridge.request || !bridge.subscribeView) return null;
  const conn = await bridge.getConnection();
  if (!conn?.baseUrl) return null;
  return createBridgeHttpRuntimeClient(bridge, conn.baseUrl);
}
