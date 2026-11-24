import { isPersonaBearingBindingKind, isPersonaSelfWriteToolName } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import { isT3McpToolAllowed } from "@t3tools/provider-pi/server/toolCeiling";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import { ToolSearchToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ToolSearchToolkit, {
  tool_search: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const { thread, executionToolIds, executionKind } =
        yield* McpInvocationContext.McpInvocationContext.pipe(
          Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "tool_search")),
        );
      const exposure = yield* McpToolExposure.McpToolExposure;
      const allows = (name: string) => {
        if (isPersonaSelfWriteToolName(name) && !isPersonaBearingBindingKind(executionKind)) {
          return false;
        }
        return (
          thread.execution === undefined ||
          (executionToolIds !== undefined && isT3McpToolAllowed(executionToolIds, name))
        );
      };
      return { tools: yield* exposure.search(thread.providerSessionId, query, allows) };
    }),
  ),
});
