import type { AuthEnvironmentScope, EnvironmentAuthorizationError } from "@exodus/contracts/access";
import {
  AccountRpcGroup,
  AuthorizedExodusCommandRpcGroup,
  AuthorizedExodusQueryRpcGroup,
  CollaborationRpcGroup,
  GitTerminalRpcGroup,
  OrchestrationRpcGroup,
  ProjectWorkspaceRpcGroup,
  ServerSelfUpdateRpcGroup,
  SystemDevicePreviewRpcGroup,
  WorkspaceCollaborationRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
} from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { type Rpc, RpcGroup } from "effect/rpc";

import { rpcAuthorizationError } from "../../../access/policy/PolicyEngine.ts";
import { RpcInstrumentation } from "../../../host/diagnostics/tracing/RpcInstrumentation.ts";

// Middleware added later wraps earlier middleware, so instrumentation records rejected calls too.
export const ServerCollaborationRpcGroup = CollaborationRpcGroup.middleware(RpcInstrumentation);
export const ServerProjectWorkspaceRpcGroup =
  ProjectWorkspaceRpcGroup.middleware(RpcInstrumentation);
export const ServerWorkspaceCollaborationRpcGroup =
  WorkspaceCollaborationRpcGroup.middleware(RpcInstrumentation);
export const ServerGitTerminalRpcGroup = GitTerminalRpcGroup.middleware(RpcInstrumentation);
export const ServerSelfUpdateWsRpcGroup = ServerSelfUpdateRpcGroup.middleware(RpcInstrumentation);
export const ServerSystemDevicePreviewRpcGroup =
  SystemDevicePreviewRpcGroup.middleware(RpcInstrumentation);
export const ServerAccountRpcGroup = AccountRpcGroup.middleware(RpcInstrumentation);
export const ServerExecutionRpcGroup = OrchestrationRpcGroup.middleware(RpcInstrumentation);
export const ServerExodusCommandRpcGroup =
  AuthorizedExodusCommandRpcGroup.middleware(RpcInstrumentation);
export const ServerExodusQueryRpcGroup =
  AuthorizedExodusQueryRpcGroup.middleware(RpcInstrumentation);

export const SERVER_WS_DOMAIN_RPC_GROUPS = [
  ServerCollaborationRpcGroup,
  ServerProjectWorkspaceRpcGroup,
  ServerWorkspaceCollaborationRpcGroup,
  ServerGitTerminalRpcGroup,
  ServerSystemDevicePreviewRpcGroup,
  ServerAccountRpcGroup,
  ServerExecutionRpcGroup,
  ServerExodusCommandRpcGroup,
  ServerExodusQueryRpcGroup,
] as const;

type RpcRequests = { readonly requests: ReadonlyMap<string, Rpc.Any> };

function assertUniqueTags(tags: Iterable<string>, source: string): void {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const tag of tags) {
    if (seen.has(tag)) duplicates.add(tag);
    seen.add(tag);
  }
  if (duplicates.size > 0) {
    throw new Error(`Duplicate WebSocket RPC ${source}: ${[...duplicates].sort().join(", ")}`);
  }
}

export function assembleServerWsRpcGroup<
  const Groups extends ReadonlyArray<RpcGroup.Any & RpcRequests>,
>(groups: Groups) {
  assertUniqueTags(
    groups.flatMap((group) => [...group.requests.keys()]),
    "methods",
  );
  return RpcGroup.make().merge(...groups);
}

export const ServerWsRpcGroup = assembleServerWsRpcGroup(SERVER_WS_DOMAIN_RPC_GROUPS);

export interface BoundWsRpcHandlers<Services, Requirements> {
  readonly group: RpcRequests;
  readonly handlers: Readonly<Record<string, unknown>>;
  readonly context: Effect.Effect<Context.Context<Services>, never, Requirements>;
}

export function bindWsRpcHandlers<R extends Rpc.Any, Handlers extends RpcGroup.HandlersFrom<R>>(
  group: RpcGroup.RpcGroup<R>,
  handlers: Handlers,
) {
  return { group, handlers, context: group.toHandlers(handlers) };
}

function assertHandlerCoverage(group: RpcRequests, handlerTags: ReadonlySet<string>): void {
  const missing = [...group.requests.keys()].filter((tag) => !handlerTags.has(tag));
  const unexpected = [...handlerTags].filter((tag) => !group.requests.has(tag));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      [
        missing.length > 0 ? `Missing WebSocket RPC handlers: ${missing.sort().join(", ")}` : "",
        unexpected.length > 0
          ? `Unexpected WebSocket RPC handlers: ${unexpected.sort().join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join(". "),
    );
  }
}

type BoundServices<Binding> =
  Binding extends BoundWsRpcHandlers<infer Services, infer _Requirements> ? Services : never;
type BoundRequirements<Binding> =
  Binding extends BoundWsRpcHandlers<infer _Services, infer Requirements> ? Requirements : never;

const mergeBoundHandlerContexts = Effect.fn("ws.assembleWsRpcHandlers")(function* <
  const Bindings extends ReadonlyArray<{
    readonly group: RpcRequests;
    readonly handlers: Readonly<Record<string, unknown>>;
    readonly context: unknown;
  }>,
>(
  bindings: Bindings &
    ReadonlyArray<BoundWsRpcHandlers<never, BoundRequirements<Bindings[number]>>>,
): Effect.fn.Return<
  Context.Context<BoundServices<Bindings[number]>>,
  never,
  BoundRequirements<Bindings[number]>
> {
  const contexts: Array<Context.Context<never>> = [];
  for (const binding of bindings) {
    contexts.push(yield* binding.context);
  }
  // Each validated binding contributes its domain handler services into the merged context.
  return Context.mergeAll(...contexts) as Context.Context<BoundServices<Bindings[number]>>;
});

export function assembleWsRpcHandlers<
  const Bindings extends ReadonlyArray<{
    readonly group: RpcRequests;
    readonly handlers: Readonly<Record<string, unknown>>;
    readonly context: unknown;
  }>,
>(
  group: RpcRequests,
  bindings: Bindings &
    ReadonlyArray<BoundWsRpcHandlers<never, BoundRequirements<Bindings[number]>>>,
): Effect.Effect<
  Context.Context<BoundServices<Bindings[number]>>,
  never,
  BoundRequirements<Bindings[number]>
> {
  const tags = bindings.flatMap(({ handlers }) => Object.keys(handlers));
  assertUniqueTags(tags, "handlers");
  assertHandlerCoverage(group, new Set(tags));
  for (const binding of bindings) {
    assertHandlerCoverage(binding.group, new Set(Object.keys(binding.handlers)));
    const unbound = [...binding.group.requests.keys()].filter(
      (tag) => typeof binding.handlers[tag] !== "function",
    );
    if (unbound.length > 0) {
      throw new Error(`Unbound WebSocket RPC handlers: ${unbound.sort().join(", ")}`);
    }
  }
  return mergeBoundHandlerContexts(bindings);
}

export type OrchestrationHandshakeResult =
  | { readonly ok: true; readonly channel: "orchestration" | "server-self-update" }
  | {
      readonly ok: false;
      readonly code:
        | "orchestration_protocol_incompatible"
        | "schema_fingerprint_missing"
        | "schema_fingerprint_mismatch"
        | "server_self_update_channel_incompatible";
      readonly message: string;
      readonly receivedSchemaFingerprint: string | null;
    };

export function hasCompatibleOrchestrationProtocol(url: URL): boolean {
  return (
    url.searchParams.get(ORCHESTRATION_PROTOCOL_QUERY_PARAM) ===
    String(ORCHESTRATION_PROTOCOL_VERSION)
  );
}

export function validateOrchestrationHandshake(url: URL): OrchestrationHandshakeResult {
  if (url.searchParams.has(SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM)) {
    const channelVersion =
      url.searchParams.get(SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM)?.trim() ?? "";
    if (channelVersion === String(SERVER_SELF_UPDATE_CHANNEL_VERSION)) {
      return { ok: true, channel: "server-self-update" };
    }
    return {
      ok: false,
      code: "server_self_update_channel_incompatible",
      message: `Unsupported ${SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM} handshake parameter (expected ${SERVER_SELF_UPDATE_CHANNEL_VERSION}). Update the host manually.`,
      receivedSchemaFingerprint: url.searchParams.get(SCHEMA_FINGERPRINT_QUERY_PARAM),
    };
  }
  if (!hasCompatibleOrchestrationProtocol(url)) {
    return {
      ok: false,
      code: "orchestration_protocol_incompatible",
      message: `Update this client to one that supports orchestration protocol ${ORCHESTRATION_PROTOCOL_VERSION}.`,
      receivedSchemaFingerprint: url.searchParams.get(SCHEMA_FINGERPRINT_QUERY_PARAM),
    };
  }
  const received = url.searchParams.get(SCHEMA_FINGERPRINT_QUERY_PARAM)?.trim() ?? "";
  if (received.length === 0) {
    return {
      ok: false,
      code: "schema_fingerprint_missing",
      message: `Missing required ${SCHEMA_FINGERPRINT_QUERY_PARAM} handshake parameter (expected ${ORCHESTRATION_SCHEMA_FINGERPRINT}). Update this client to match the server RPC and stream schemas.`,
      receivedSchemaFingerprint: null,
    };
  }
  if (received !== ORCHESTRATION_SCHEMA_FINGERPRINT) {
    return {
      ok: false,
      code: "schema_fingerprint_mismatch",
      message: `Schema fingerprint mismatch (received ${received}, expected ${ORCHESTRATION_SCHEMA_FINGERPRINT}). Update this client or server so both share the same RPC and stream schemas.`,
      receivedSchemaFingerprint: received,
    };
  }
  return { ok: true, channel: "orchestration" };
}

export function readSettingsClient(url: URL) {
  const capabilities = url.searchParams.get(CLIENT_CAPABILITIES_QUERY_PARAM)?.split(",") ?? [];
  return { secretReferences: capabilities.includes(SETTINGS_SECRET_REFERENCES_CAPABILITY) };
}

export function authorizeScopedEffect<A, E, R>(
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  requiredScope: AuthEnvironmentScope,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | EnvironmentAuthorizationError, R> {
  return scopes.includes(requiredScope)
    ? effect
    : Effect.fail(rpcAuthorizationError(requiredScope));
}
