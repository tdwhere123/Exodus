/**
 * Desktop → Runtime adapter surface (frozen paths in evidence DESKTOP-CONTRACT).
 * Default implementation is fixture mock until bootstrap mounts /v1/biz/* + /v1/stream.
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
 * Connection facts for a future HTTP client.
 * DESKTOP-CONTRACT §0: Bearer stays in main; preload exposes non-secret APIs.
 * Do not hard-code tokens in source.
 */
export type RuntimeConnection = {
  baseUrl: string;
};

export type RuntimeClient = {
  readonly mode: "mock" | "http";
  health(): Promise<{ ok: boolean; service?: string; writable?: boolean; stopped?: boolean }>;
  /** Prototype shell projection — mock until ViewHub snapshot drives UI. */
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
  /** Demo-only presence patch; no-op shape for HTTP later. */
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
  return {
    id: m.id,
    roomId: m.roomId,
    author: m.author,
    body: m.body,
    quote: m.quote,
    attachment: m.attachment,
    status: m.status,
  };
}

/** Fixture-backed client — product path must switch to HTTP after domain mounts routes. */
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
      // Mock only — does not persist; HTTP will PATCH /v1/biz/agents/:agentId.
      return {
        ...current,
        modelRef: patch.modelRef ?? current.modelRef,
        instructions: patch.instructions ?? current.instructions,
        configRevision: current.configRevision + 1,
      };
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
      // Reserved: POST /v1/biz/rooms/:roomId/messages
      // Optimistic pending only — never optimistic approve/success.
      const { clientId } = await enqueuePendingSend(roomId, body.content);
      return {
        outcome: "pending-local",
        requestId: body.requestId,
        messageId: clientId,
        roomId,
      };
    },
    subscribeView(options) {
      // No SSE in mock mode. Reserved: GET /v1/stream?cursor=<seq>
      void options;
      return () => undefined;
    },
    async stopSession(logicalSessionId) {
      // Mock acknowledges shape only — real stop is POST /v1/biz/sessions/:id/stop (Pi cancel).
      return { ok: true, logicalSessionId };
    },
    applyIncrementalDemo,
  };
}

let active: RuntimeClient = createMockRuntimeClient();

export function getRuntimeClient(): RuntimeClient {
  return active;
}

/** Test / future HTTP swap — product default remains mock until routes mount. */
export function setRuntimeClient(client: RuntimeClient): void {
  active = client;
}

export function resetRuntimeClientToMock(): void {
  active = createMockRuntimeClient();
}

/** Seed for a future HTTP client; paths frozen in DESKTOP-CONTRACT, not implemented here. */
export function createHttpRuntimeClientPlaceholder(_connection: RuntimeConnection): RuntimeClient {
  void _connection;
  throw new Error(
    "HTTP runtime client not mounted yet — wait for bootstrap /v1/biz/* and /v1/stream",
  );
}
