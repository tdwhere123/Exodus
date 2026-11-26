import { CreateBotsToolName } from "@exodus/contracts/exodus";
import { isExodusMcpToolAllowed } from "@exodus/provider-pi/server/toolCeiling";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Option from "effect/Option";

import * as SourceAuthorization from "../exodus/authorization/SourceAuthorization.ts";
import {
  NATIVE_DIRECT_TOOLS,
  TOOL_SEARCH_NAME,
  type ToolExposureSessionContext,
} from "../exodus/tool-policy/toolExposurePolicy.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";

export const TOOL_SEARCH = TOOL_SEARCH_NAME;

/** Fallback direct set for legacy native threads in deferring mode. */
const DIRECT_TOOLS: ReadonlySet<string> = new Set([...NATIVE_DIRECT_TOOLS, TOOL_SEARCH]);

const MAX_RESULTS = 10;
// Sessions that ended are never reported here, so keep only the newest.
const MAX_SESSIONS = 256;

export interface ListedTool {
  readonly name: string;
  readonly description: string;
}

export class McpToolExposure extends Context.Service<
  McpToolExposure,
  {
    /** Finds tools for the query and lists them to the session from now on. */
    readonly search: (
      providerSessionId: string,
      query: string,
      allows?: (name: string) => boolean,
    ) => Effect.Effect<ReadonlyArray<ListedTool>>;
    readonly isLoaded: (providerSessionId: string, tool: string) => boolean;
    readonly isListed: (providerSessionId: string, tool: string) => boolean;
  }
>()("@exodus/server/mcp/McpToolExposure") {}

type ResolvedBaseSession = Omit<ToolExposureSessionContext, "deferredToolSearchEnabled">;

const FAIL_CLOSED_BASE_SESSION: ResolvedBaseSession = {
  kind: "ephemeral_worker",
  projectId: null,
  isMainBot: false,
  hasActiveProjectGrant: false,
  allowedToolIds: new Set(),
  failClosed: true,
};

// `httpAuth` allocates a fresh invocation scope per HTTP request, so caching on
// object identity avoids repeated live SQLite/authorization reads across per-tool checks.
const resolvedBaseSessions = new WeakMap<
  McpInvocationContext.McpInvocationScope,
  ResolvedBaseSession
>();

const resolveProtectedBaseSession = Effect.fnUntraced(function* (
  scope: McpInvocationContext.McpInvocationScope,
): Effect.fn.Return<ResolvedBaseSession> {
  const cached = resolvedBaseSessions.get(scope);
  if (cached !== undefined) return cached;

  const thread = scope.thread;
  if (thread?.execution === undefined || scope.executionToolIds === undefined) {
    resolvedBaseSessions.set(scope, FAIL_CLOSED_BASE_SESSION);
    return FAIL_CLOSED_BASE_SESSION;
  }
  const sourceAuth = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  if (sourceAuth === undefined) return FAIL_CLOSED_BASE_SESSION;
  const lookup = yield* Effect.result(sourceAuth.readLiveCallerByThread(thread.threadId));
  if (Result.isFailure(lookup)) return FAIL_CLOSED_BASE_SESSION;
  const liveCaller = lookup.success;
  if (
    liveCaller === undefined ||
    (scope.executionKind !== undefined && scope.executionKind !== liveCaller.kind)
  ) {
    resolvedBaseSessions.set(scope, FAIL_CLOSED_BASE_SESSION);
    return FAIL_CLOSED_BASE_SESSION;
  }
  let hasActiveProjectGrant = false;
  if (liveCaller.projectId !== null) {
    const grant = yield* Effect.result(sourceAuth.authorizeProjectAccess(liveCaller, liveCaller.projectId));
    if (Result.isFailure(grant)) return FAIL_CLOSED_BASE_SESSION;
    hasActiveProjectGrant = grant.success.decision === "allow";
  }
  const resolved: ResolvedBaseSession = {
    kind: liveCaller.kind,
    projectId: liveCaller.projectId,
    isMainBot:
      liveCaller.kind === "bot_main" &&
      isExodusMcpToolAllowed(scope.executionToolIds, CreateBotsToolName),
    hasActiveProjectGrant,
    allowedToolIds: scope.executionToolIds,
  };
  resolvedBaseSessions.set(scope, resolved);
  return resolved;
});

export const resolveInvocationPolicySession = Effect.fnUntraced(function* (
  scope: McpInvocationContext.McpInvocationScope | undefined,
  options: { readonly deferredToolSearchEnabled: boolean },
): Effect.fn.Return<ToolExposureSessionContext> {
  if (scope === undefined || (scope.client !== undefined && scope.thread === undefined)) {
    return {
      kind: "outside_client",
      projectId: null,
      isMainBot: false,
      hasActiveProjectGrant: false,
      deferredToolSearchEnabled: false,
      allowedToolIds: undefined,
    };
  }
  if (scope.thread === undefined || scope.thread.execution === undefined) {
    return {
      kind: "native_thread",
      projectId: null,
      isMainBot: false,
      hasActiveProjectGrant: false,
      deferredToolSearchEnabled: options.deferredToolSearchEnabled,
      allowedToolIds: scope.executionToolIds,
    };
  }
  const base = yield* resolveProtectedBaseSession(scope);
  return {
    ...base,
    deferredToolSearchEnabled: options.deferredToolSearchEnabled,
  };
});

const score = (tool: ListedTool, terms: ReadonlyArray<string>) => {
  const name = tool.name.toLowerCase();
  const description = tool.description.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (term === name) total += 100;
    else if (name.includes(term)) total += 3;
    else if (description.includes(term)) total += 1;
  }
  return total;
};

export const make = (
  tools: () => ReadonlyArray<ListedTool>,
  announceListChanged: () => Effect.Effect<void>,
) => {
  const loaded = new Map<string, Set<string>>();
  const load = (providerSessionId: string, names: ReadonlyArray<string>) => {
    const listed = loaded.get(providerSessionId) ?? new Set<string>();
    loaded.delete(providerSessionId);
    loaded.set(providerSessionId, listed);
    for (const name of names) listed.add(name);
    for (const oldest of loaded.keys()) {
      if (loaded.size <= MAX_SESSIONS) break;
      loaded.delete(oldest);
    }
  };
  const isLoaded = (providerSessionId: string, tool: string) =>
    loaded.get(providerSessionId)?.has(tool) === true;

  return McpToolExposure.of({
    search: Effect.fn("McpToolExposure.search")(function* (providerSessionId, query, allows) {
      const terms = query
        .toLowerCase()
        .split(/[^a-z0-9_]+/u)
        .filter(Boolean);
      const found = tools()
        .filter((tool) => tool.name !== TOOL_SEARCH && (allows?.(tool.name) ?? true))
        .map((tool) => ({ tool, score: score(tool, terms) }))
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_RESULTS)
        .map((match) => match.tool);
      if (found.length > 0) {
        load(
          providerSessionId,
          found.map((tool) => tool.name),
        );
        yield* announceListChanged();
      }
      return found;
    }),
    isLoaded,
    isListed: (providerSessionId, tool) =>
      DIRECT_TOOLS.has(tool) || isLoaded(providerSessionId, tool),
  });
};
