import {
  clampedPositiveInt,
  OrchestratorMcpFailure,
} from "@exodus/contracts/protocol/mcp";
import { NonNegativeInt } from "@exodus/contracts/protocol/identity";
import {
  PreviewAutomationError,
  PreviewListResult,
  PreviewTabId,
} from "@exodus/contracts/workspace";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { ExodusToolCategoryTag } from "../../../../../access/tool-policy/toolExposurePolicy.ts";
import * as ThreadManagementService from "../../../../../execution/engine/threads/ThreadManagementService.ts";
import * as PreviewManager from "../../../../../workspace/preview/session/Manager.ts";
import * as PreviewAutomationBroker from "../../../../../workspace/preview/session/PreviewAutomationBroker.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";

const shared = {
  failure: Schema.Union([PreviewAutomationError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PreviewManager.PreviewManager,
    PreviewAutomationBroker.PreviewAutomationBroker,
  ],
};
const PreviewListTool = Tool.make("exodus_preview_list", {
  ...shared,
  description:
    "List this thread's preview tabs. Only `runtime:'server'` entries can be automated here. Others are in the user's local desktop app. Never pass a non-server `tabId` to a `preview_*` tool. Tell the user that tab is on their local desktop and this environment cannot reach it.",
  parameters: Schema.Struct({
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(clampedPositiveInt(50)),
  }),
  success: Schema.Struct({
    ...PreviewListResult.fields,
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(ExodusToolCategoryTag, "project_preview")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
const PreviewCloseTool = Tool.make("exodus_preview_close", {
  ...shared,
  description:
    "Close one preview tab this thread owns. Use it on a tab you opened for your own check when you finish.",
  parameters: Schema.Struct({ tabId: PreviewTabId }),
  success: Schema.Struct({}),
})
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "project_preview")
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
export const PreviewControlsToolkit = Toolkit.make(PreviewListTool, PreviewCloseTool);
