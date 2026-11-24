import {
  AuthOrchestrationOperateScope,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  WS_METHODS,
  WsRpcGroup,
  type AuthEnvironmentScope,
  type EnvironmentAuthorizationError,
  type ScheduledTaskListResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { RpcGroup } from "effect/rpc";

import { rpcAuthorizationError } from "../auth/RpcAuthorization.ts";
import * as McpAppRequests from "../mcpApps/McpAppRequests.ts";
import { RpcInstrumentation } from "../observability/RpcInstrumentation.ts";

// Middleware added later wraps middleware added earlier, so instrumentation wraps authorization.
export const ServerWsRpcGroup = WsRpcGroup.middleware(RpcInstrumentation);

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
type AgentSessionWsRpc = Extract<
  ServerWsRpc,
  { readonly _tag: typeof WS_METHODS.agentSessionsScan | typeof WS_METHODS.agentSessionsImport }
>;
const isAgentSessionWsRpc = (rpc: ServerWsRpc): rpc is AgentSessionWsRpc =>
  rpc._tag === WS_METHODS.agentSessionsScan || rpc._tag === WS_METHODS.agentSessionsImport;
export type OtherWsRpc = Exclude<ServerWsRpc, SplitWsRpc | AgentSessionWsRpc>;
const isOtherWsRpc = (rpc: ServerWsRpc): rpc is OtherWsRpc =>
  !isSplitWsRpc(rpc) && !isAgentSessionWsRpc(rpc);

const serverWsRpcs = Array.from(ServerWsRpcGroup.requests.values());
export const SplitWsRpcGroup = RpcGroup.make(...serverWsRpcs.filter(isSplitWsRpc));
export const OtherWsRpcGroup = RpcGroup.make(...serverWsRpcs.filter(isOtherWsRpc));
export const CoreWsRpcGroup = ServerWsRpcGroup.omit(
  WS_METHODS.agentSessionsScan,
  WS_METHODS.agentSessionsImport,
);
export const AgentSessionWsRpcGroup = RpcGroup.make(...serverWsRpcs.filter(isAgentSessionWsRpc));

export const layerAgentSessionRpcs = AgentSessionWsRpcGroup.toLayer(
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    // The scanner's candidates and import read lock are shared across sockets.
    const scanner = yield* Effect.cached(
      Effect.gen(function* () {
        const [Scanner, ProviderSessionRuntime] = yield* Effect.promise(() =>
          Promise.all([
            import("../project/AgentSessionScanner.ts"),
            import("../persistence/ProviderSessionRuntime.ts"),
          ]),
        );
        const services = yield* Layer.buildWithScope(
          Scanner.layer.pipe(Layer.provideMerge(ProviderSessionRuntime.layer)),
          scope,
        );
        return {
          services,
          service: Context.get(services, Scanner.AgentSessionScanner),
        };
      }),
    );
    const importer = yield* Effect.cached(
      Effect.gen(function* () {
        const Importer = yield* Effect.promise(() => import("../project/AgentSessionImporter.ts"));
        const scannerContext = (yield* scanner).services;
        const importerContext = yield* Layer.buildWithScope(
          Importer.layer.pipe(Layer.provide(Layer.succeedContext(scannerContext))),
          scope,
        );
        return Context.get(importerContext, Importer.AgentSessionImporter);
      }),
    );
    return AgentSessionWsRpcGroup.of({
      [WS_METHODS.agentSessionsScan]: () => Effect.flatMap(scanner, ({ service }) => service.scan),
      [WS_METHODS.agentSessionsImport]: (input) =>
        Effect.flatMap(importer, (service) => service.importRecentAgentThreads(input)),
    });
  }),
);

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
