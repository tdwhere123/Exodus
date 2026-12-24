import { type ToolExposureSessionContext } from "../../../access/policy/PolicyEngine.ts";
import { CreateBotsToolName } from "@exodus/contracts/bot";
import { isExodusMcpToolAllowed } from "@exodus/provider-core/server/toolCeiling";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import {
  TOOL_SEARCH_NAME,
  type ExodusToolCatalog,
  type ExodusToolCatalogEntry,
} from "../../../access/tool-policy/toolCatalog.ts";
import type * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";

const MAX_RESULTS = 10;
// Sessions that ended are never reported here, so keep only the newest.
const MAX_SESSIONS = 256;

export interface SearchableToolSummary {
  readonly name: string;
  readonly description: string;
}

export class McpToolExposure extends Context.Service<
  McpToolExposure,
  {
    readonly getCatalog: () => ExodusToolCatalog;
    /** Finds tools for the query and lists them to the session from now on. */
    readonly searchDeferredTools: (
      providerSessionId: string,
      query: string,
      allows?: (entry: ExodusToolCatalogEntry) => boolean,
    ) => Effect.Effect<ReadonlyArray<SearchableToolSummary>>;
    readonly isToolLoaded: (providerSessionId: string, toolName: string) => boolean;
    readonly isToolListed: (providerSessionId: string, toolName: string) => boolean;
  }
>()("@exodus/server/transport/mcp/access/McpToolExposure") {}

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

const resolveAuthorizedExecutionBaseSession = Effect.fnUntraced(function* (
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
    const grant = yield* Effect.result(
      sourceAuth.checkProjectAccessReadOnly(liveCaller, liveCaller.projectId),
    );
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

export const resolveToolExposureSession = Effect.fnUntraced(function* (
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
  const base = yield* resolveAuthorizedExecutionBaseSession(scope);
  return {
    ...base,
    deferredToolSearchEnabled: options.deferredToolSearchEnabled,
  };
});

const scoreToolSearchMatch = (entry: ExodusToolCatalogEntry, terms: ReadonlyArray<string>) => {
  const name = entry.name.toLowerCase();
  const description = entry.description.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (term === name) total += 100;
    else if (name.includes(term)) total += 3;
    else if (description.includes(term)) total += 1;
  }
  return total;
};

export const createToolExposureService = (options: {
  readonly getCatalog: () => ExodusToolCatalog;
  readonly isToolEnabledForRequest?: (toolName: string) => boolean;
  readonly announceListChanged: () => Effect.Effect<void>;
}) => {
  const loadedToolsBySession = new Map<string, Set<string>>();
  const recordLoadedToolsForSession = (
    providerSessionId: string,
    toolNames: ReadonlyArray<string>,
  ) => {
    const listed = loadedToolsBySession.get(providerSessionId) ?? new Set<string>();
    loadedToolsBySession.delete(providerSessionId);
    loadedToolsBySession.set(providerSessionId, listed);
    for (const name of toolNames) listed.add(name);
    for (const oldest of loadedToolsBySession.keys()) {
      if (loadedToolsBySession.size <= MAX_SESSIONS) break;
      loadedToolsBySession.delete(oldest);
    }
  };
  const isToolLoaded = (providerSessionId: string, toolName: string) =>
    loadedToolsBySession.get(providerSessionId)?.has(toolName) === true;

  return McpToolExposure.of({
    getCatalog: options.getCatalog,
    searchDeferredTools: Effect.fn("McpToolExposure.searchDeferredTools")(
      function* (providerSessionId, query, allows) {
        const terms = query
          .toLowerCase()
          .split(/[^a-z0-9_]+/u)
          .filter(Boolean);
        const catalog = options.getCatalog();
        const found = catalog.entries
          .filter(
            (entry) =>
              entry.name !== TOOL_SEARCH_NAME &&
              (options.isToolEnabledForRequest?.(entry.name) ?? true) &&
              (allows?.(entry) ?? true),
          )
          .map((entry) => ({ entry, score: scoreToolSearchMatch(entry, terms) }))
          .filter((match) => match.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, MAX_RESULTS)
          .map(({ entry }) => ({ name: entry.name, description: entry.description }));
        if (found.length > 0) {
          recordLoadedToolsForSession(
            providerSessionId,
            found.map((tool) => tool.name),
          );
          yield* options.announceListChanged();
        }
        return found;
      },
    ),
    isToolLoaded,
    isToolListed: (providerSessionId, toolName) =>
      toolName === TOOL_SEARCH_NAME ||
      options.getCatalog().byName.get(toolName)?.nativeDirect === true ||
      isToolLoaded(providerSessionId, toolName),
  });
};
