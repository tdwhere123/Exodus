import type { SecretReference } from "@exodus/contracts/access";
import { ExternalMcpToolName } from "@exodus/contracts/protocol/mcp";
import type { SecretResolver } from "@exodus/secret-provider-core/server/SecretResolver";
import { responsePayloads } from "@exodus/shared/mcpResponsePayloads";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  guardCredentialEndpoint,
  nodeOutboundLookup,
  pinnedOutboundFetch,
} from "../../platform/http/outboundUrlGuard.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";

export const DiscoveredTools = Schema.Array(
  Schema.Struct({
    name: ExternalMcpToolName,
    signature: Schema.String,
    description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  }),
).check(Schema.isMaxLength(256));
const initialized = Schema.decodeUnknownEffect(
  Schema.Struct({
    protocolVersion: Schema.Literals(["2025-11-25", "2025-06-18", "2025-03-26"]),
    capabilities: Schema.Struct({ tools: Schema.Struct({}) }),
  }),
);
const toolsPage = Schema.decodeUnknownEffect(
  Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: ExternalMcpToolName,
        description: Schema.optionalKey(Schema.String),
        inputSchema: Schema.Record(Schema.String, Schema.Json),
        outputSchema: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
        annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
      }),
    ).check(Schema.isMaxLength(256)),
    nextCursor: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
    ),
  }),
);
const envelope = Schema.decodeUnknownEffect(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.optionalKey(Schema.Int),
    result: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.Unknown),
    method: Schema.optionalKey(Schema.String),
  }),
);
const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const unavailable = "unavailable" as const;
const needsAuth = "authorization_required" as const;
const maxPageBytes = 512 * 1024;

export interface DiscoveryIo {
  readonly resolve: typeof nodeOutboundLookup;
  readonly send: typeof pinnedOutboundFetch;
}
export const liveDiscoveryIo: DiscoveryIo = {
  resolve: nodeOutboundLookup,
  send: pinnedOutboundFetch,
};

const denied = "not_granted" as const;
const repeated = "already_requested" as const;
const callOutput = Schema.decodeUnknownEffect(
  Schema.Struct({
    isError: Schema.optionalKey(Schema.Boolean),
    content: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optionalKey(Schema.String),
      }),
    ),
    structuredContent: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  }),
);

/** Consume exactly one result for this request, ignoring advisory notifications. */
const decodeResponse = Effect.fn("ExternalMcp.decodeResponse")(function* (
  current: number,
  response: {
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly body: Uint8Array | ReadableStream<Uint8Array>;
  },
) {
  const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json" && type !== "text/event-stream")
    return yield* Effect.fail(unavailable);
  const payloads = responsePayloads(
    new Response(
      response.body instanceof Uint8Array ? new Uint8Array(response.body) : response.body,
      { headers: { "content-type": type } },
    ),
    () => unavailable,
  );
  const first = yield* payloads.pipe(
    Stream.mapEffect((item) => envelope(item)),
    Stream.filter((row) => !(row.id === undefined && row.method?.startsWith("notifications/"))),
    Stream.runHead,
  );
  if (
    first._tag === "None" ||
    first.value.id !== current ||
    first.value.method !== undefined ||
    first.value.error !== undefined ||
    first.value.result === undefined
  )
    return yield* Effect.fail(unavailable);
  return first.value.result;
});

const readCatalog = Effect.fn("ExternalMcp.readCatalog")(function* <E>(
  request: (method: "tools/list", params: Schema.Json) => Effect.Effect<unknown, E>,
  accepts: (value: string) => boolean,
) {
  const catalog = new Map<
    string,
    {
      readonly signature: string;
      readonly description?: string;
      readonly inputSchema: Schema.Json;
    }
  >();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (cursors.size >= 8) return yield* Effect.fail(unavailable);
    const page = yield* toolsPage(yield* request("tools/list", cursor ? { cursor } : {}));
    for (const tool of page.tools) {
      if (
        catalog.size >= 256 ||
        catalog.has(tool.name) ||
        tool.inputSchema.type !== "object" ||
        !accepts(tool.name)
      )
        return yield* Effect.fail(unavailable);
      const description = tool.description?.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
      catalog.set(tool.name, {
        ...(description && accepts(description)
          ? { description: description.slice(0, 512).toWellFormed() }
          : {}),
        signature: canonicalJsonDigest(tool),
        inputSchema: tool.inputSchema,
      });
    }
    cursor = page.nextCursor;
    if (cursor !== undefined) {
      if (cursors.has(cursor)) return yield* Effect.fail(unavailable);
      cursors.add(cursor);
    }
  } while (cursor !== undefined);
  return catalog;
});

// A private, short-lived session. Configuration checks receive no callable client.
const openSession = Effect.fn("ExternalMcp.openSession")(function* (
  endpoint: string,
  credential: SecretReference | null,
  resolver: SecretResolver["Service"] | undefined,
  live: Effect.Effect<boolean>,
  io: DiscoveryIo,
  oauthToken?: Effect.Effect<string, "authorization_required">,
) {
  if (!(yield* live)) return yield* Effect.fail(denied);
  const { url, addresses } = yield* guardCredentialEndpoint(endpoint, io.resolve);
  if (credential && (!resolver || oauthToken)) return yield* Effect.fail(needsAuth);
  const token = oauthToken
    ? yield* oauthToken
    : credential && resolver
      ? (yield* resolver.read([credential], { fresh: true }))[0]
      : null;
  if (
    token === undefined ||
    (token !== null && (!/^[A-Za-z0-9._~+/=-]+$/.test(token) || token.length > 8192))
  ) {
    return yield* Effect.fail(needsAuth);
  }
  let sessionId: string | undefined;
  let protocol: string | undefined;
  const send = Effect.fn("ExternalMcp.exchange")(function* (
    body?: string,
    consumeEvents?: (body: ReadableStream<Uint8Array>) => Promise<void>,
  ) {
    if (!(yield* live)) return yield* Effect.fail(denied);
    const response = yield* io.send({
      url: url.href,
      addresses,
      method: body === undefined ? "DELETE" : "POST",
      maxBytes: maxPageBytes,
      deadlineMs: body === undefined ? 1500 : 5000,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token === null ? {} : { authorization: "Bearer " + token }),
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        ...(protocol ? { "mcp-protocol-version": protocol } : {}),
      },
      ...(body === undefined ? {} : { body }),
      ...(consumeEvents ? { consumeEvents } : {}),
    });
    if (response.status === 401 || response.status === 403) return yield* Effect.fail(needsAuth);
    if (response.status < 200 || response.status >= 300 || response.body.byteLength > maxPageBytes)
      return yield* Effect.fail(unavailable);
    const session = response.headers["mcp-session-id"];
    if (session !== undefined) {
      if (!/^[!-~]{1,512}$/.test(session) || (sessionId !== undefined && sessionId !== session))
        return yield* Effect.fail(unavailable);
      sessionId = session;
    }
    return response;
  });
  yield* Effect.addFinalizer(() => (sessionId ? send().pipe(Effect.ignore) : Effect.void));
  let id = 0;
  const request = Effect.fn("ExternalMcp.request")(function* (
    method: "initialize" | "tools/list" | "tools/call",
    params: Schema.Json,
  ) {
    const current = ++id;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    let streamed: unknown;
    const response = yield* send(
      yield* encodeMessage({ jsonrpc: "2.0", id: current, method, params }),
      async (body) => {
        streamed = await run(
          decodeResponse(current, { headers: { "content-type": "text/event-stream" }, body }),
        );
      },
    );
    if (streamed !== undefined) return streamed;
    return yield* decodeResponse(current, response);
  });
  const init = yield* initialized(
    yield* request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "Exodus", version: "0.1.0" },
    }),
  );
  protocol = init.protocolVersion;
  yield* send(yield* encodeMessage({ jsonrpc: "2.0", method: "notifications/initialized" }));
  // Never return the resolved credential, session ID or service endpoint to a caller.
  const accepts = (value: string) =>
    value.length <= 32_768 &&
    !value.includes(url.href) &&
    (!sessionId || !value.includes(sessionId)) &&
    (!token || !value.includes(token));
  return { catalog: yield* readCatalog(request, accepts), request, accepts };
});

type SessionArgs = Parameters<typeof openSession>;
export const discoverTools = Effect.fn("ExternalMcp.discoverTools")(
  function* (...args: SessionArgs) {
    const { catalog } = yield* openSession(...args);
    // The bounded description is display-only. Tool schemas stay off the persisted catalog.
    return [...catalog]
      .map(([name, { signature, description }]) => ({
        name,
        signature,
        ...(description ? { description } : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "en"));
  },
  Effect.scoped,
  Effect.timeout(15_000),
  Effect.mapError((error) => (error === needsAuth ? needsAuth : unavailable)),
);

type GrantedTool = {
  readonly name: string;
  readonly signature: string;
  readonly call?: {
    readonly args: Schema.Json;
    readonly claim: Effect.Effect<boolean>;
  };
};

/** Re-negotiate on the actual session, then match the grant to the exact advertised tool.
 * The dispatch slot is claimed once, only after the final schema check. No retries.
 */
export const useGrantedTool = Effect.fn("ExternalMcp.useGrantedTool")(
  function* (tool: GrantedTool, ...args: SessionArgs) {
    const { catalog, request, accepts } = yield* openSession(...args);
    const current = catalog.get(tool.name);
    if (!current || current.signature !== tool.signature) return yield* Effect.fail(unavailable);
    if (!tool.call) {
      const inputSchema = yield* encodeMessage(current.inputSchema);
      if (!accepts(inputSchema)) return yield* Effect.fail(unavailable);
      return { isError: false, untrustedData: inputSchema };
    }
    if (!(yield* tool.call.claim)) return yield* Effect.fail(repeated);
    const result = yield* callOutput(
      yield* request("tools/call", { name: tool.name, arguments: tool.call.args }),
    );
    const text = result.content.flatMap((item) =>
      item.type === "text" && item.text !== undefined ? [item.text] : [],
    );
    const data = yield* encodeMessage({
      text,
      omittedNonText: result.content.length - text.length,
      structuredContent: result.structuredContent ?? null,
    });
    if (!accepts(data)) return yield* Effect.fail(unavailable);
    return { isError: result.isError === true, untrustedData: data };
  },
  Effect.scoped,
  Effect.timeout(20_000),
  Effect.mapError((error) =>
    error === denied || error === repeated || error === needsAuth ? error : unavailable,
  ),
);
