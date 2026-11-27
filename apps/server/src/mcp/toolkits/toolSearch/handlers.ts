import * as Effect from "effect/Effect";

import {
  isToolSearchableByPolicy,
  TOOL_SEARCH_NAME,
} from "../../../exodus/tool-policy/toolExposurePolicy.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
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
