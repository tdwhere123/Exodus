import {
  commandDisplayText,
  turnItemNeedsDetailFetch,
  turnItemDetailRevision,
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

import {
  callHeading,
  mapCheckpointStep,
  mapDynamicToolStep,
  mapSubagentStep,
  mapTodoListStep,
} from "./traceRichStepMapping";
import type {
  ToolTraceStatus,
  ExecutionTraceTurnItem,
  ToolTraceStep,
  TraceActionHooks,
} from "./traceTypes";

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
): ToolTraceStep {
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

  return { id: item.id, kind: "thinking", label, ...(detail ? { detail } : {}), status };
}

function mapCommandStep(
  item: Extract<ExecutionTraceTurnItem, { type: "command_execution" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ToolTraceStep {
  const commandText = item.input.trim() ? commandDisplayText(item.input) : "";
  const output = commandItemOutput(item);
  const monoOutput = output?.trim()
    ? output
    : item.exitCode !== undefined && item.exitCode !== 0 && status === "error"
      ? resolve(msg("Exit code {code}", { code: item.exitCode }))
      : undefined;

  return {
    id: item.id,
    kind: "command",
    ...(item.executionLocation ? { executionLocation: item.executionLocation } : {}),
    ...callHeading({
      name: item.title === "bash" || item.title === "powershell" ? item.title : item.type,
      target: commandText.split(/\r?\n/, 1)[0],
    }),
    ...(item.input ? { detail: item.input } : {}),
    ...(monoOutput !== undefined ? { monoOutput } : {}),
    status,
  };
}

function mapFileChangeStep(
  item: Extract<ExecutionTraceTurnItem, { type: "file_change" }>,
  status: ToolTraceStatus,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ToolTraceStep {
  const path = formatWorkspaceRelativePath(item.fileName, options.workspaceRoot);
  const heading = callHeading({
    name: item.title === "edit" || item.title === "write" ? item.title : item.type,
    target: path,
  });
  const detail =
    item.changes && item.changes.length > 1
      ? item.changes
          .map((change) => formatWorkspaceRelativePath(change.path, options.workspaceRoot))
          .join("\n")
      : item.fileName;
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
    id: item.id,
    kind: "edit",
    ...heading,
    ...(detail ? { detail } : {}),
    ...(lineStats ? { lineStats } : {}),
    ...(monoOutput !== undefined ? { monoOutput } : {}),
    ...(action ? { actionLabel: action.actionLabel, onAction: action.onAction } : {}),
    status,
  };
}

function mapSearchStep(
  item: Extract<ExecutionTraceTurnItem, { type: "file_search" | "web_search" }>,
  status: ToolTraceStatus,
): ToolTraceStep {
  const target = item.type === "file_search" ? item.pattern?.trim() : item.patterns?.join(", ");
  const monoOutput = turnItemOutputText(item);
  return {
    id: item.id,
    kind: "search",
    status,
    ...callHeading({ name: item.type, target }),
    ...(target ? { detail: target } : {}),
    ...(monoOutput ? { monoOutput } : {}),
  };
}

function mapExecutionStep(
  item: ExecutionTraceTurnItem,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ToolTraceStep {
  const status = resolveTurnItemTraceStatus(item);
  switch (item.type) {
    case "reasoning":
      return mapReasoningStep(item, status, resolve);
    case "command_execution":
      return mapCommandStep(item, status, resolve);
    case "file_change":
      return mapFileChangeStep(item, status, options, resolve);
    case "file_search":
    case "web_search":
      return mapSearchStep(item, status);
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
): ToolTraceStep {
  const step = mapExecutionStep(item, options, resolve);
  const phase = item.status === "idle" ? "pending" : item.status;
  if (
    phase === "waiting" ||
    phase === "pending" ||
    phase === "cancelled" ||
    phase === "interrupted"
  ) {
    return {
      ...step,
      phase,
      label: step.call ? step.label : item.title?.trim() || resolve(msg("Tool activity")),
    };
  }
  if (step.status !== "running" && turnItemNeedsDetailFetch(item)) {
    return {
      ...step,
      detailRequest: {
        threadId: item.threadId,
        itemId: item.id,
        revision: turnItemDetailRevision(item),
      },
    };
  }
  return step;
}
