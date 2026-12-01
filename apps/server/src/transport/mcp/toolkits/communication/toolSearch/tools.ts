import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import {
  ExodusToolCategoryTag,
  TOOL_SEARCH_NAME,
} from "../../../../../access/tool-policy/toolExposurePolicy.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as McpToolExposure from "../../../access/McpToolExposure.ts";

const ToolSearchTool = Tool.make(TOOL_SEARCH_NAME, {
  description:
    "Load Exodus tools you do not have yet, then call them by name. Search by name or purpose: history (exodus_history_*), threads (exodus_thread_*), projects (exodus_project_*), worktrees, preview_* browser, device_*, html_preview/html_render, pull requests and guides, attachments, request_secret, environment links. Exact names work too.",
  parameters: Schema.Struct({ query: Schema.String.check(Schema.isMaxLength(500)) }),
  success: Schema.Struct({
    tools: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext, McpToolExposure.McpToolExposure],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "discovery")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ToolSearchToolkit = Toolkit.make(ToolSearchTool);
