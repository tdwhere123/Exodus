import type {
  OrchestrationV2GetTurnItemInput,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";

export type ToolTraceStatus = "running" | "done" | "error";

export interface HistoryTraceCitation {
  readonly href: string;
  readonly link: HistoryLinkTarget;
  readonly conversationTitle: string;
  readonly excerpt: string;
  readonly createdAt: string;
}

export interface ToolTraceStep {
  readonly id: string;
  readonly kind: "thinking" | "read" | "edit" | "command" | "search" | "delegate";
  readonly label: string;
  readonly detail?: string;
  readonly executionLocation?: { readonly host: string; readonly cwd: string };
  readonly lineStats?: {
    readonly additions: number | undefined;
    readonly deletions: number | undefined;
  };
  readonly monoOutput?: string;
  /** An empty array is a decoded result with no history entries. */
  readonly historyCitations?: readonly HistoryTraceCitation[] | undefined;
  readonly historyDetailRequest?: OrchestrationV2GetTurnItemInput;
  readonly onOpenHistoryLink?: ((target: HistoryLinkTarget) => void) | undefined;
  readonly status?: ToolTraceStatus;
  /** Preserve distinctions the coarse visibility state intentionally groups together. */
  readonly phase?: "pending" | "waiting" | "cancelled" | "interrupted";
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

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
  readonly onOpenHistoryLink?: ((target: HistoryLinkTarget) => void) | undefined;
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
