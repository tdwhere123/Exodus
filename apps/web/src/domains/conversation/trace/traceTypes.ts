import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";

import type { ToolTraceStatus, ToolTraceStep } from "./ConversationToolTrace";

export type ExecutionTraceTurnItem = Extract<
  OrchestrationV2TurnItem,
  {
    readonly type:
      | "reasoning"
      | "command_execution"
      | "file_change"
      | "file_search"
      | "web_search"
      | "dynamic_tool"
      | "subagent"
      | "checkpoint"
      | "todo_list";
  }
>;

export interface TraceDiffTarget {
  readonly item: OrchestrationV2TurnItem;
  readonly path?: string | undefined;
}

export interface TraceActionHooks {
  readonly workspaceRoot?: string | undefined;
  readonly onOpenFile?: ((path: string) => void) | undefined;
  readonly onOpenDiff?: ((target: TraceDiffTarget) => void) | undefined;
}

export type SummaryBucket =
  | "command"
  | "edit"
  | "delegate"
  | "checkpoint"
  | "read"
  | "search"
  | "todo"
  | "tool"
  | "thinking";

export interface ProjectedStepEntry {
  readonly item: ExecutionTraceTurnItem;
  readonly step: ToolTraceStep;
  readonly bucket: SummaryBucket;
  readonly status: ToolTraceStatus;
}
