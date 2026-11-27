import {
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
  type EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import {
  AuthorizedExodusCommandRpcGroup,
  AuthorizedExodusQueryRpcGroup,
  CollaborationRpcGroup,
  GitTerminalRpcGroup,
  OrchestrationRpcGroup,
  ProjectWorkspaceRpcGroup,
  SystemDevicePreviewRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
} from "@exodus/contracts/host";
import type { ScheduledTaskListResult } from "@exodus/contracts/legacy-ade";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { type Rpc, RpcGroup } from "effect/rpc";

import { rpcAuthorizationError } from "../../../access/session/RpcAuthorization.ts";
import { RpcInstrumentation } from "../../../host/diagnostics/tracing/RpcInstrumentation.ts";

// Middleware added later wraps earlier middleware, so instrumentation records rejected calls too.
export const ServerCollaborationRpcGroup = CollaborationRpcGroup.middleware(RpcInstrumentation);
export const ServerProjectWorkspaceRpcGroup =
  ProjectWorkspaceRpcGroup.middleware(RpcInstrumentation);
export const ServerGitTerminalRpcGroup = GitTerminalRpcGroup.middleware(RpcInstrumentation);
export const ServerSystemDevicePreviewRpcGroup =
  SystemDevicePreviewRpcGroup.middleware(RpcInstrumentation);
export const ServerOrchestrationRpcGroup = OrchestrationRpcGroup.middleware(RpcInstrumentation);
export const ServerExodusCommandRpcGroup =
  AuthorizedExodusCommandRpcGroup.middleware(RpcInstrumentation);
export const ServerExodusQueryRpcGroup = AuthorizedExodusQueryRpcGroup.middleware(RpcInstrumentation);

export const SERVER_WS_DOMAIN_RPC_GROUPS = [
  ServerCollaborationRpcGroup,
  ServerProjectWorkspaceRpcGroup,
  ServerGitTerminalRpcGroup,
  ServerSystemDevicePreviewRpcGroup,
  ServerOrchestrationRpcGroup,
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
  assertUniqueTags(groups.flatMap((group) => [...group.requests.keys()]), "methods");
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
