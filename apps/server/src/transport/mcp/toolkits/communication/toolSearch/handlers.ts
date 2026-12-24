import * as Effect from "effect/Effect";

import { isToolSearchableByPolicy } from "../../../../../access/policy/PolicyEngine.ts";
import { TOOL_SEARCH_NAME } from "../../../../../access/tool-policy/toolCatalog.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import * as McpToolExposure from "../../../access/McpToolExposure.ts";
import { ToolSearchToolkit } from "./tools.ts";

const searchAvailableToolsForCaller = Effect.fn("ToolSearch.searchAvailableToolsForCaller")(
  function* (query: string) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const { thread } = yield* McpInvocationContext.requireThreadScope(scope, TOOL_SEARCH_NAME);
    const session = yield* McpToolExposure.resolveToolExposureSession(scope, {
      deferredToolSearchEnabled: true,
    });
    const exposure = yield* McpToolExposure.McpToolExposure;
    const catalog = exposure.getCatalog();
    return {
      tools: yield* exposure.searchDeferredTools(thread.providerSessionId, query, (entry) =>
        isToolSearchableByPolicy(catalog, session, entry.name),
      ),
    };
  },
);

export const layer = McpToolAccess.toLayer(ToolSearchToolkit, {
  tool_search: McpToolAccess.readsAsCaller(({ query }) => searchAvailableToolsForCaller(query)),
});
