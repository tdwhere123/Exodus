import * as Effect from "effect/Effect";

import { isToolSearchableByPolicy } from "../../../exodus/tool-policy/toolExposurePolicy.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import { ToolSearchToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ToolSearchToolkit, {
  tool_search: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "tool_search");
      const session = yield* McpToolExposure.resolveInvocationPolicySession(scope, {
        deferredToolSearchEnabled: true,
      });
      const exposure = yield* McpToolExposure.McpToolExposure;
      return {
        tools: yield* exposure.search(thread.providerSessionId, query, (name) =>
          isToolSearchableByPolicy(session, name),
        ),
      };
    }),
  ),
});
