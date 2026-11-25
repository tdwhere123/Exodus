import {
  AuthOrchestrationOperateScope,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  WsRpcGroup,
  type AuthEnvironmentScope,
  type EnvironmentAuthorizationError,
  type ScheduledTaskListResult,
} from "@exodus/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RpcGroup } from "effect/rpc";

import { rpcAuthorizationError } from "../auth/RpcAuthorization.ts";
import * as McpAppRequests from "../mcpApps/McpAppRequests.ts";
import { RpcInstrumentation } from "../observability/RpcInstrumentation.ts";

// Middleware added later wraps middleware added earlier, so instrumentation wraps authorization.
const ServerWsRpcGroup = WsRpcGroup.middleware(RpcInstrumentation);

// RpcGroup.toLayer derives each handler's requirements by scanning every RPC in
// the group, so its type cost grows with handlers × RPCs. Near 200 methods that
// crosses TypeScript's instantiation limit and the layer's requirements degrade to
// `any`, so the handlers are registered as two disjoint, smaller groups.
type ServerWsRpc = RpcGroup.Rpcs<typeof ServerWsRpcGroup>;
const SPLIT_WS_RPC_PREFIXES = [
  "server",
  "pullRequests",
  "issues",
  "issueTrackers",
  "provider",
  "orchestration",
] as const;
export type SplitWsRpc = Extract<
  ServerWsRpc,
  { readonly _tag: `${(typeof SPLIT_WS_RPC_PREFIXES)[number]}.${string}` }
>;
const isSplitWsRpc = (rpc: ServerWsRpc): rpc is SplitWsRpc =>
  SPLIT_WS_RPC_PREFIXES.some((prefix) => rpc._tag.startsWith(`${prefix}.`));
export type OtherWsRpc = Exclude<ServerWsRpc, SplitWsRpc>;
const isOtherWsRpc = (rpc: ServerWsRpc): rpc is OtherWsRpc => !isSplitWsRpc(rpc);

const serverWsRpcs = Array.from(ServerWsRpcGroup.requests.values());
export const SplitWsRpcGroup = RpcGroup.make(...serverWsRpcs.filter(isSplitWsRpc));
export const OtherWsRpcGroup = RpcGroup.make(...serverWsRpcs.filter(isOtherWsRpc));
export const CoreWsRpcGroup = ServerWsRpcGroup;

export const makeLazyMcpAppRequests = Effect.fn("ws.makeLazyMcpAppRequests")(function* () {
  return yield* Effect.cached(
    Layer.buildWithScope(McpAppRequests.layer, yield* Effect.scope).pipe(
      Effect.provideContext(yield* Effect.context<Layer.Services<typeof McpAppRequests.layer>>()),
      Effect.map(Context.get(McpAppRequests.McpAppRequests)),
    ),
  );
});

export function hasCompatibleOrchestrationProtocol(url: URL): boolean {
  return (
    url.searchParams.get(ORCHESTRATION_PROTOCOL_QUERY_PARAM) ===
    String(ORCHESTRATION_PROTOCOL_VERSION)
  );
}

export function readSettingsClient(url: URL) {
  const capabilities = url.searchParams.get(CLIENT_CAPABILITIES_QUERY_PARAM)?.split(",") ?? [];
  return { secretReferences: capabilities.includes(SETTINGS_SECRET_REFERENCES_CAPABILITY) };
}

// Webhook URLs start agents; expose them only to operate-scoped sessions while keeping tasks readable.
export function withVisibleWebhookUrls(
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  result: ScheduledTaskListResult,
): ScheduledTaskListResult {
  return scopes.includes(AuthOrchestrationOperateScope)
    ? result
    : {
        ...result,
        tasks: result.tasks.map(({ webhook: _webhook, ...task }) => task),
      };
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
