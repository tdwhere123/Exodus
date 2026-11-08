import type { IncomingMessage, ServerResponse } from "node:http";
import { ErrorCode } from "@exodus/contracts";
import {
  AgentRegistryError,
  MessageIdempotencyError,
  RoomMessageError,
  getAgent,
  getDefaultAgent,
  listAgents,
  updateAgent,
  ensureRoom,
  listRooms,
  listRoomMessages,
  postRoomMessage,
  getMessageDeliveryAck,
  type AgentRecord,
  type BizStore,
  type HostActor,
  type RoomKind,
  type ViewHub,
  ROOM_KINDS,
} from "../biz/index.js";
import type { GenerationCancelRegistry } from "../biz/generation-cancel.js";
import type { DeliveryDeps } from "../biz/types.js";
import { deliverAllPending } from "../biz/outbox.js";
import type { BizMessageRow, RoomRow } from "../biz/types.js";

/** Desktop loopback host actor — never taken from client body.author. */
export const DESKTOP_HOST_ACTOR: HostActor = { kind: "user", id: "desktop-local" };

export type BizHttpContext = {
  store: BizStore | null;
  hub: ViewHub | null;
  writable: boolean;
  hostActor: HostActor;
  generations: GenerationCancelRegistry;
  /**
   * Optional Pi delivery deps. When absent, messages still commit; outbox stays pending.
   * Wired from lifecycle attachPiWire (007/052 piDeliveryDepsFromHarness).
   */
  deliveryDeps?: DeliveryDeps | null;
  /** When Pi is wired: create/bind session_map before outbox commit for deliveries. */
  ensureLogicalSession?:
    | ((
        store: BizStore,
        logicalSessionId: string,
        roomId?: string | null,
      ) => Promise<{ logicalSessionId: string; piConversationId: string }>)
    | null;
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, limit = 256_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function requireStore(
  ctx: BizHttpContext,
  res: ServerResponse,
): BizStore | null {
  if (!ctx.store || !ctx.hub) {
    json(res, 503, {
      error: ErrorCode.STORAGE_UNAVAILABLE,
      detail: "biz store not open",
    });
    return null;
  }
  return ctx.store;
}

function requireWritable(ctx: BizHttpContext, res: ServerResponse): boolean {
  if (!ctx.writable) {
    json(res, 503, {
      error: ErrorCode.FORBIDDEN,
      detail: "runtime not writable",
    });
    return false;
  }
  return true;
}

/** Contract §1 minimal + displayName alias for AgentRecord.name. */
export function toPublicAgent(a: AgentRecord): Record<string, unknown> {
  return {
    agentId: a.agentId,
    status: a.status,
    configRevision: a.configRevision,
    modelRef: a.modelRef,
    displayName: a.name,
    isDefault: a.isDefault,
    instructions: a.instructions,
    name: a.name,
    description: a.description,
    thinkingProfile: a.thinkingProfile,
    enabledSkillIds: a.enabledSkillIds,
    toolPolicyRef: a.toolPolicyRef,
    resourceProfileRef: a.resourceProfileRef,
    defaultWorkspaceId: a.defaultWorkspaceId,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

export function toPublicRoom(r: RoomRow): Record<string, unknown> {
  return {
    roomId: r.room_id,
    kind: r.kind,
    title: r.title,
    status: r.status,
    revision: r.revision,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function toPublicMessage(m: BizMessageRow): Record<string, unknown> {
  let payload: unknown = null;
  try {
    payload = JSON.parse(m.payload_json);
  } catch {
    payload = m.payload_json;
  }
  const text =
    payload &&
    typeof payload === "object" &&
    payload !== null &&
    "text" in payload &&
    typeof (payload as { text?: unknown }).text === "string"
      ? (payload as { text: string }).text
      : undefined;
  return {
    messageId: m.message_id,
    roomId: m.room_id,
    author: { kind: m.author_kind, id: m.author_id },
    payload,
    ...(text !== undefined ? { text } : {}),
    workItemId: m.work_item_id,
    createdAt: m.created_at,
  };
}

function mapDomainError(err: unknown): { status: number; body: Record<string, unknown> } | null {
  if (err instanceof MessageIdempotencyError) {
    return {
      status: 409,
      body: {
        error: ErrorCode.IDEMPOTENCY_CONFLICT,
        detail: err.message,
        requestId: err.requestId,
        existingMessageId: err.existingMessageId,
      },
    };
  }
  if (err instanceof AgentRegistryError || err instanceof RoomMessageError) {
    const code = err.code;
    const status =
      code === ErrorCode.NOT_FOUND
        ? 404
        : code === ErrorCode.VALIDATION
          ? 400
          : code === ErrorCode.UNAUTHORIZED
            ? 401
            : code === ErrorCode.REVISION_CONFLICT || code === ErrorCode.IDEMPOTENCY_CONFLICT
              ? 409
              : code === ErrorCode.FORBIDDEN
                ? 403
                : 400;
    return { status, body: { error: code, detail: err.message } };
  }
  return null;
}

/**
 * Handle /v1/biz/* desktop consumption routes (contract DESKTOP-CONTRACT §1/§2/§5).
 * Does not mount bare /v1/rooms* or /v1/agents* aliases.
 */
export async function handleBizRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: BizHttpContext,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const { pathname } = url;
  const method = req.method ?? "GET";

  if (!pathname.startsWith("/v1/biz/")) return false;

  const store = requireStore(ctx, res);
  if (!store) return true;
  const hub = ctx.hub!;

  // --- agents ---
  if (pathname === "/v1/biz/agents" && method === "GET") {
    const agents = listAgents(store.db);
    json(res, 200, { agents: agents.map(toPublicAgent) });
    return true;
  }

  if (pathname === "/v1/biz/agents/default" && method === "GET") {
    const agent = getDefaultAgent(store.db);
    if (!agent) {
      json(res, 404, { error: ErrorCode.NOT_FOUND, detail: "no default agent" });
      return true;
    }
    json(res, 200, { agent: toPublicAgent(agent) });
    return true;
  }

  const agentMatch = pathname.match(/^\/v1\/biz\/agents\/([^/]+)$/);
  if (agentMatch && method === "GET") {
    const agentId = decodeURIComponent(agentMatch[1]!);
    const agent = getAgent(store.db, agentId);
    if (!agent) {
      json(res, 404, { error: ErrorCode.NOT_FOUND, detail: `agent not found: ${agentId}` });
      return true;
    }
    json(res, 200, { agent: toPublicAgent(agent) });
    return true;
  }

  if (agentMatch && method === "PATCH") {
    if (!requireWritable(ctx, res)) return true;
    const agentId = decodeURIComponent(agentMatch[1]!);
    let body: {
      modelRef?: string;
      instructions?: string;
      ifMatchRevision?: number;
      name?: string;
      description?: string | null;
      thinkingProfile?: string;
      enabledSkillIds?: string[];
    };
    try {
      body = JSON.parse(await readBody(req)) as typeof body;
    } catch {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "invalid JSON body" });
      return true;
    }
    try {
      const patch: Parameters<typeof updateAgent>[1] = { agentId };
      if (body.modelRef !== undefined) patch.modelRef = body.modelRef;
      if (body.instructions !== undefined) patch.instructions = body.instructions;
      if (body.ifMatchRevision !== undefined) patch.ifMatchRevision = body.ifMatchRevision;
      if (body.name !== undefined) patch.name = body.name;
      if (body.description !== undefined) patch.description = body.description;
      if (body.thinkingProfile !== undefined) patch.thinkingProfile = body.thinkingProfile;
      if (body.enabledSkillIds !== undefined) patch.enabledSkillIds = body.enabledSkillIds;
      const updated = updateAgent(store.db, patch);
      json(res, 200, { agent: toPublicAgent(updated) });
    } catch (err) {
      const mapped = mapDomainError(err);
      if (mapped) {
        json(res, mapped.status, mapped.body);
        return true;
      }
      throw err;
    }
    return true;
  }

  // --- rooms ---
  if (pathname === "/v1/biz/rooms" && method === "GET") {
    json(res, 200, { rooms: listRooms(store.db).map(toPublicRoom) });
    return true;
  }

  if (pathname === "/v1/biz/rooms" && method === "POST") {
    if (!requireWritable(ctx, res)) return true;
    let body: { roomId?: string; kind?: string; title?: string };
    try {
      body = JSON.parse(await readBody(req)) as typeof body;
    } catch {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "invalid JSON body" });
      return true;
    }
    const roomId = typeof body.roomId === "string" ? body.roomId.trim() : "";
    const kind = body.kind;
    if (!roomId) {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "roomId required" });
      return true;
    }
    if (!kind || !(ROOM_KINDS as readonly string[]).includes(kind)) {
      json(res, 400, {
        error: ErrorCode.VALIDATION,
        detail: `kind must be one of: ${ROOM_KINDS.join(", ")}`,
      });
      return true;
    }
    const room = ensureRoom(store.db, {
      roomId,
      kind: kind as RoomKind,
      title: body.title ?? null,
    });
    json(res, 200, { room: toPublicRoom(room) });
    return true;
  }

  const messagesMatch = pathname.match(/^\/v1\/biz\/rooms\/([^/]+)\/messages$/);
  if (messagesMatch && method === "GET") {
    const roomId = decodeURIComponent(messagesMatch[1]!);
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Number(limitRaw) : 50;
    const beforeCreatedAt = url.searchParams.get("beforeCreatedAt");
    const beforeMessageId = url.searchParams.get("beforeMessageId");
    const before =
      beforeCreatedAt && beforeMessageId
        ? { createdAt: beforeCreatedAt, messageId: beforeMessageId }
        : null;
    const page = listRoomMessages(store.db, roomId, {
      limit: Number.isFinite(limit) ? limit : 50,
      before,
    });
    json(res, 200, {
      roomId,
      items: page.items.map(toPublicMessage),
      nextBefore: page.nextBefore,
    });
    return true;
  }

  if (messagesMatch && method === "POST") {
    if (!requireWritable(ctx, res)) return true;
    const roomId = decodeURIComponent(messagesMatch[1]!);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    } catch {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "invalid JSON body" });
      return true;
    }
    // Path roomId wins; strip any client-claimed author (hostActor binds author).
    const { author: _ignoredAuthor, roomId: _ignoredRoom, ...rest } = body;
    void _ignoredAuthor;
    void _ignoredRoom;
    try {
      const deliveries = Array.isArray(rest.deliveries)
        ? (rest.deliveries as Array<{ logicalSessionId: string; deliveryId?: string }>)
        : [];
      // Bind logical sessions to Pi conversations before journal requires session_map.
      if (ctx.deliveryDeps && ctx.ensureLogicalSession && deliveries.length > 0) {
        for (const d of deliveries) {
          if (typeof d?.logicalSessionId === "string" && d.logicalSessionId.trim()) {
            await ctx.ensureLogicalSession(store, d.logicalSessionId.trim(), roomId);
          }
        }
      }
      const result = postRoomMessage(store.db, ctx.hostActor, {
        ...(rest as {
          requestId: string;
          content?: string;
          contentParts?: import("../biz/types.js").MessagePayload["contentParts"];
          recipientAgentIds?: string[];
          replyTo?: string | null;
          threadId?: string | null;
          workItemId?: string | null;
          causationId?: string | null;
          correlationId?: string | null;
          sourceRef?: unknown | null;
          visibility?: import("../biz/types.js").MessageVisibility;
          deliveries?: Array<{ logicalSessionId: string; deliveryId?: string }>;
        }),
        roomId,
        requestId: typeof rest.requestId === "string" ? rest.requestId : "",
      });
      hub.publish({
        kind: "message",
        entityId: result.messageId,
        revision: 1,
        type: "message.appended",
        payload: {
          messageId: result.messageId,
          roomId: result.roomId,
          outcome: result.outcome,
          author: result.author,
          requestId: result.requestId,
        },
      });
      let deliveryState = result.deliveryState;
      let deliveryOutcomes: Array<{ deliveryId: string; outcome: string; error?: string }> | undefined;
      // Delivery: use Pi deps when wired; otherwise leave pending outbox (库路径).
      if (ctx.deliveryDeps && result.outbox.some((o) => o.status === "pending")) {
        try {
          const delivered = await deliverAllPending(store, ctx.deliveryDeps);
          deliveryOutcomes = delivered.map((d) => ({
            deliveryId: d.row.delivery_id,
            outcome: d.outcome,
            ...(d.error ? { error: d.error } : {}),
          }));
          deliveryState = getMessageDeliveryAck(store.db, result.messageId);
        } catch (err) {
          // Persist already committed; never invent success — surface failure explicitly.
          deliveryOutcomes = [
            {
              deliveryId: "*",
              outcome: "failed",
              error: err instanceof Error ? err.message : String(err),
            },
          ];
          deliveryState = getMessageDeliveryAck(store.db, result.messageId);
        }
      }
      json(res, 200, {
        outcome: result.outcome,
        requestId: result.requestId,
        messageId: result.messageId,
        roomId: result.roomId,
        author: result.author,
        payload: result.payload,
        createdAt: result.createdAt,
        deliveryState,
        ...(deliveryOutcomes ? { deliveryOutcomes } : {}),
      });
    } catch (err) {
      const mapped = mapDomainError(err);
      if (mapped) {
        json(res, mapped.status, mapped.body);
        return true;
      }
      throw err;
    }
    return true;
  }

  // --- session stop (Pi cancel current generation; never global-stop) ---
  const stopMatch = pathname.match(/^\/v1\/biz\/sessions\/([^/]+)\/stop$/);
  if (stopMatch && method === "POST") {
    if (!requireWritable(ctx, res)) return true;
    const logicalSessionId = decodeURIComponent(stopMatch[1]!);
    const result = await ctx.generations.cancel(logicalSessionId);
    json(res, 200, result);
    return true;
  }

  json(res, 404, { error: ErrorCode.NOT_FOUND, detail: `no biz route: ${method} ${pathname}` });
  return true;
}

/**
 * GET /v1/stream?cursor= — ViewHub.subscribe. Auth same as other /v1.
 * Disconnect ≠ stop workers (hub contract).
 */
export function handleViewStream(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: BizHttpContext,
): boolean {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/v1/stream" || (req.method ?? "GET") !== "GET") {
    return false;
  }
  if (!ctx.hub) {
    json(res, 503, {
      error: ErrorCode.STORAGE_UNAVAILABLE,
      detail: "view hub not open",
    });
    return true;
  }
  const cursorParam = url.searchParams.get("cursor");
  const lastEventId = req.headers["last-event-id"];
  let cursorSeq: number | null = null;
  if (cursorParam != null && cursorParam !== "") {
    const n = Number(cursorParam);
    cursorSeq = Number.isFinite(n) ? n : null;
  } else if (typeof lastEventId === "string" && lastEventId !== "") {
    const n = Number(lastEventId);
    cursorSeq = Number.isFinite(n) ? n : null;
  }
  ctx.hub.subscribe(res, cursorSeq);
  return true;
}
