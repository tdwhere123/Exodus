import {
  commandDisplayText,
  commandProgramName,
  exodusToolResultIndicatesFailure,
  liveThoughtLine,
  turnItemOutputText,
} from "@exodus/client-runtime/execution/work-log";
import type {
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemStatus,
} from "@exodus/contracts/execution";
import { commandItemOutput } from "@exodus/shared/commandOutput";
import { msg } from "gt-react";

import { formatWorkspaceRelativePath } from "~/domains/conversation/markdown/syntax/filePathDisplay";
import type { MessageResolver } from "~/i18n/messages";

import type { ToolTraceStatus } from "./ConversationToolTrace";
import {
  mapCheckpointStep,
  mapDynamicToolStep,
  mapSubagentStep,
  mapTodoListStep,
} from "./traceRichStepMapping";
import type { ExecutionTraceTurnItem, ProjectedStepEntry, TraceActionHooks } from "./traceTypes";

const EXECUTION_TRACE_TYPES = new Set<ExecutionTraceTurnItem["type"]>([
  "reasoning",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
  "checkpoint",
  "todo_list",
]);

const ACTIVE_ITEM_STATUSES = new Set<OrchestrationV2TurnItemStatus>([
  "idle",
  "pending",
  "running",
  "waiting",
]);

const TERMINAL_ERROR_STATUSES = new Set<OrchestrationV2TurnItemStatus>([
  "failed",
  "cancelled",
  "interrupted",
]);

export function isExecutionTraceItem(
  item: OrchestrationV2TurnItem,
): item is ExecutionTraceTurnItem {
  return EXECUTION_TRACE_TYPES.has(item.type as ExecutionTraceTurnItem["type"]);
}

/**
 * Streaming and partial items must never resolve as finalized completion.
 * Any active lifecycle status, streaming flag, or missing `completedAt` on a
 * `"completed"` item keeps it in-flight until a terminal snapshot arrives.
 */
function isTurnItemStreamingOrPartial(item: OrchestrationV2TurnItem): boolean {
  if (ACTIVE_ITEM_STATUSES.has(item.status)) return true;
  if (item.type === "reasoning" && item.streaming) return true;
  if (item.status === "completed" && item.completedAt === null) return true;
  return false;
}

export function resolveTurnItemTraceStatus(item: OrchestrationV2TurnItem): ToolTraceStatus {
  if (TERMINAL_ERROR_STATUSES.has(item.status)) return "error";
  if (isTurnItemStreamingOrPartial(item)) return "running";
  if (item.type === "command_execution") {
    if (item.exitCode !== undefined && item.exitCode !== 0) return "error";
    if (item.outputIndicatesFailure) return "error";
  }
  if (item.type === "dynamic_tool" && exodusToolResultIndicatesFailure(item.output)) {
    return "error";
  }
  return item.status === "completed" && item.completedAt !== null ? "done" : "running";
}

function mapReasoningStep(
  item: Extract<ExecutionTraceTurnItem, { type: "reasoning" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const trimmed = item.text.trim();
  const title = item.title?.trim();
  const headline = title || (trimmed ? liveThoughtLine(trimmed) : "");
  const label =
    headline ||
    (status === "running"
      ? resolve(msg("Thinking"))
      : status === "error"
        ? item.status === "cancelled"
          ? resolve(msg("Thinking cancelled"))
          : item.status === "interrupted"
            ? resolve(msg("Thinking interrupted"))
            : resolve(msg("Reasoning failed"))
        : resolve(msg("Thought", { $context: "noun, a reasoning step" })));
  const detail = trimmed && (trimmed.includes("\n") || trimmed !== label) ? trimmed : undefined;

  return {
    item,
    bucket: "thinking",
    status,
    step: { id: item.id, kind: "thinking", label, ...(detail ? { detail } : {}), status },
  };
}

function commandLabel(
  program: string | null,
  rawStatus: OrchestrationV2TurnItemStatus,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): string {
  if (status === "running") {
    return program
      ? resolve(msg("Running {program}", { program }))
      : resolve(msg("Running command"));
  }
  if (status === "error") {
    if (rawStatus === "cancelled") {
      return program
        ? resolve(msg("Cancelled {program}", { program }))
        : resolve(msg("Cancelled command"));
    }
    if (rawStatus === "interrupted") {
      return program
        ? resolve(msg("Stopped {program}", { program }))
        : resolve(msg("Stopped command"));
    }
    return program ? resolve(msg("Failed {program}", { program })) : resolve(msg("Failed command"));
  }
  return program ? resolve(msg("Ran {program}", { program })) : resolve(msg("Ran command"));
}

function mapCommandStep(
  item: Extract<ExecutionTraceTurnItem, { type: "command_execution" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const commandText = item.input.trim() ? commandDisplayText(item.input) : "";
  const program = item.input.trim() ? commandProgramName(item.input) : null;
  const output = commandItemOutput(item);
  const monoOutput = output?.trim()
    ? output
    : item.exitCode !== undefined && item.exitCode !== 0 && status === "error"
      ? resolve(msg("Exit code {code}", { code: item.exitCode }))
      : undefined;

  return {
    item,
    bucket: "command",
    status,
    step: {
      id: item.id,
      kind: "command",
      ...(item.executionLocation ? { executionLocation: item.executionLocation } : {}),
      label: commandLabel(program, item.status, status, resolve),
      ...(commandText ? { detail: commandText } : {}),
      ...(monoOutput !== undefined ? { monoOutput } : {}),
      status,
    },
  };
}

function mapFileChangeStep(
  item: Extract<ExecutionTraceTurnItem, { type: "file_change" }>,
  status: ToolTraceStatus,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const path = formatWorkspaceRelativePath(item.fileName, options.workspaceRoot);
  const label =
    status === "running"
      ? resolve(msg("Editing {path}", { path }))
      : status === "error"
        ? item.status === "cancelled"
          ? resolve(msg("Cancelled edit to {path}", { path }))
          : item.status === "interrupted"
            ? resolve(msg("Stopped editing {path}", { path }))
            : resolve(msg("Failed to edit {path}", { path }))
        : resolve(msg("Edited {path}", { path }));

  const detail =
    item.changes && item.changes.length > 1
      ? item.changes
          .map((change) => formatWorkspaceRelativePath(change.path, options.workspaceRoot))
          .join("\n")
      : undefined;
  const { additions, deletions } = item;
  const lineStats =
    additions !== undefined || deletions !== undefined ? { additions, deletions } : undefined;
  const monoOutput = item.diffStr?.trim() ? item.diffStr.trim() : undefined;

  // Expose file/diff navigation only after finalization; never mutate Composer target or CWD.
  const canAct = status === "done";
  const action =
    canAct && options.onOpenFile
      ? {
          actionLabel: resolve(msg("Open file")),
          onAction: () => options.onOpenFile!(item.fileName),
        }
      : canAct && options.onOpenDiff
        ? {
            actionLabel: resolve(msg("View diff")),
            onAction: () => options.onOpenDiff!({ item, path: item.fileName }),
          }
        : undefined;

  return {
    item,
    bucket: "edit",
    status,
    step: {
      id: item.id,
      kind: "edit",
      label,
      ...(detail ? { detail } : {}),
      ...(lineStats ? { lineStats } : {}),
      ...(monoOutput !== undefined ? { monoOutput } : {}),
      ...(action ? { actionLabel: action.actionLabel, onAction: action.onAction } : {}),
      status,
    },
  };
}

function mapFileSearchStep(
  item: Extract<ExecutionTraceTurnItem, { type: "file_search" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const pattern = item.pattern?.trim();
  const matchCount = item.results?.length ?? 0;
  let label: string;
  if (status === "running") {
    label = pattern
      ? resolve(msg("Searching files for {pattern}", { pattern }))
      : resolve(msg("Searching files"));
  } else if (status === "error") {
    label =
      item.status === "cancelled"
        ? resolve(msg("Cancelled file search"))
        : item.status === "interrupted"
          ? resolve(msg("Stopped file search"))
          : resolve(msg("File search failed"));
  } else if (pattern && matchCount > 0) {
    label = resolve(
      msg("Found {count, plural, one {{count} match} other {{count} matches}} for {pattern}", {
        count: matchCount,
        pattern,
      }),
    );
  } else if (pattern) {
    label = resolve(msg("Searched files for {pattern}", { pattern }));
  } else if (matchCount > 0) {
    label = resolve(
      msg("Found {count, plural, one {{count} file match} other {{count} file matches}}", {
        count: matchCount,
      }),
    );
  } else {
    label = resolve(msg("Searched files"));
  }

  const monoOutput = turnItemOutputText(item) ?? undefined;
  return {
    item,
    bucket: "search",
    status,
    step: {
      id: item.id,
      kind: "search",
      label,
      ...(monoOutput !== undefined ? { monoOutput } : {}),
      status,
    },
  };
}

function mapWebSearchStep(
  item: Extract<ExecutionTraceTurnItem, { type: "web_search" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const query = item.patterns
    ?.map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
  const resultCount = item.results?.length ?? 0;
  let label: string;
  if (status === "running") {
    label = query
      ? resolve(msg("Searching web for {query}", { query }))
      : resolve(msg("Searching the web"));
  } else if (status === "error") {
    label =
      item.status === "cancelled"
        ? resolve(msg("Cancelled web search"))
        : item.status === "interrupted"
          ? resolve(msg("Stopped web search"))
          : resolve(msg("Web search failed"));
  } else if (query) {
    label = resolve(msg("Searched web for {query}", { query }));
  } else if (resultCount > 0) {
    label = resolve(
      msg("Found {count, plural, one {{count} web result} other {{count} web results}}", {
        count: resultCount,
      }),
    );
  } else {
    label = resolve(msg("Searched the web"));
  }

  const monoOutput = turnItemOutputText(item) ?? undefined;
  return {
    item,
    bucket: "search",
    status,
    step: {
      id: item.id,
      kind: "search",
      label,
      ...(monoOutput !== undefined ? { monoOutput } : {}),
      status,
    },
  };
}

function mapExecutionStep(
  item: ExecutionTraceTurnItem,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const status = resolveTurnItemTraceStatus(item);
  switch (item.type) {
    case "reasoning":
      return mapReasoningStep(item, status, resolve);
    case "command_execution":
      return mapCommandStep(item, status, resolve);
    case "file_change":
      return mapFileChangeStep(item, status, options, resolve);
    case "file_search":
      return mapFileSearchStep(item, status, resolve);
    case "web_search":
      return mapWebSearchStep(item, status, resolve);
    case "dynamic_tool":
      return mapDynamicToolStep(item, status, options, resolve);
    case "subagent":
      return mapSubagentStep(item, status, resolve);
    case "checkpoint":
      return mapCheckpointStep(item, status, options, resolve);
    case "todo_list":
      return mapTodoListStep(item, status, resolve);
  }
}

export function projectExecutionStep(
  item: ExecutionTraceTurnItem,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const entry = mapExecutionStep(item, options, resolve);
  const phase = item.status === "idle" ? "pending" : item.status;
  if (
    phase !== "waiting" &&
    phase !== "pending" &&
    phase !== "cancelled" &&
    phase !== "interrupted"
  )
    return entry;
  // Waiting is not execution and a cancellation is not a failed attempt. Keep
  // the provider's subject, but let the receipt carry the lifecycle verb.
  const subject =
    item.type === "command_execution"
      ? commandProgramName(item.input)
      : item.type === "file_change"
        ? formatWorkspaceRelativePath(item.fileName, options.workspaceRoot)
        : item.type === "dynamic_tool"
          ? item.toolName
          : item.type === "file_search"
            ? item.pattern
            : item.type === "web_search"
              ? item.patterns?.join(", ")
              : undefined;
  return {
    ...entry,
    step: {
      ...entry.step,
      phase,
      label: subject?.trim() || item.title?.trim() || resolve(msg("Tool activity")),
    },
  };
}
