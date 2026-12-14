import {
  resolveWorkEntryToolPresentation,
  toolCallLines,
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputText,
} from "@exodus/client-runtime/execution/work-log";
import {
  resolveExodusMcpToolDefinition,
  resolveExodusMcpToolId,
} from "@exodus/shared/exodusMcpToolPresentation";
import {
  classifyToolActivity,
  collectToolFilePaths,
  searchToolLabelParts,
} from "@exodus/shared/toolActivity";
import {
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@exodus/shared/toolActivityCopy";
import { msg } from "gt-react";

import { formatWorkspaceRelativePath } from "~/domains/conversation/markdown/syntax/filePathDisplay";
import type { MessageResolver } from "~/i18n/messages";

import type { ToolTraceStatus, ToolTraceStep } from "./ConversationToolTrace";
import { mapHistoryTrace } from "./historyTraceMapping";
import type {
  ExecutionTraceTurnItem,
  ProjectedStepEntry,
  SummaryBucket,
  TraceActionHooks,
} from "./traceTypes";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function resolveDynamicToolKind(item: Extract<ExecutionTraceTurnItem, { type: "dynamic_tool" }>): {
  readonly kind: ToolTraceStep["kind"];
  readonly bucket: SummaryBucket;
} {
  const inputRecord = asRecord(item.input);
  const activity = classifyToolActivity({
    itemType: "dynamic_tool_call",
    title: item.title ?? undefined,
    data: {
      ...(item.toolName ? { toolName: item.toolName } : {}),
      ...inputRecord,
    },
  });
  const mcpDefinition = resolveExodusMcpToolDefinition(item.toolName, item.input);
  const kind: ToolTraceStep["kind"] =
    item.viewedImagePath !== undefined || activity === "read"
      ? "read"
      : activity === "file_change"
        ? "edit"
        : activity === "search"
          ? "search"
          : mcpDefinition?.summaryAction === "delegate"
            ? "delegate"
            : "command";
  const bucket: SummaryBucket =
    kind === "read" || kind === "edit" || kind === "search" || kind === "delegate" ? kind : "tool";
  return { kind, bucket };
}

function resolveProviderToolLabel(
  item: Extract<ExecutionTraceTurnItem, { type: "dynamic_tool" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): string | undefined {
  return resolveWorkEntryToolPresentation(
    {
      label: item.title ?? item.toolName ?? "",
      ...(item.title ? { toolTitle: item.title } : {}),
      toolData: { toolName: item.toolName, input: item.input, output: item.output },
      toolLifecycleStatus:
        status === "running"
          ? "inProgress"
          : status === "error"
            ? item.status === "cancelled" || item.status === "interrupted"
              ? "stopped"
              : "failed"
            : "completed",
      structuredPayload: item,
    },
    undefined,
    resolve,
  )?.displayName;
}

function resolveReadLabel(
  path: string,
  additionalPaths: number,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): string {
  return status === "running"
    ? resolve(msg("Reading {path}", { path }))
    : status === "error"
      ? resolve(msg("Failed to read {path}", { path }))
      : formatReadToolLabel(path, additionalPaths, resolve);
}

function resolveDynamicToolLabel(
  item: Extract<ExecutionTraceTurnItem, { type: "dynamic_tool" }>,
  kind: ToolTraceStep["kind"],
  status: ToolTraceStatus,
  resolve: MessageResolver,
): string {
  if (kind === "search") {
    if (status === "running") {
      const { query } = searchToolLabelParts({ rawInput: item.input });
      return query ? resolve(msg("Searching {query}", { query })) : resolve(msg("Searching"));
    }
    const searchLabel = formatSearchToolLabel({ rawInput: item.input }, resolve);
    if (searchLabel) return searchLabel;
  }

  const described = dynamicToolTitle(item.toolName, item.input, item.title, resolve);
  if (described) return described;

  const toolName = item.toolName?.trim() || item.title?.trim();
  if (status === "running") {
    return toolName
      ? resolve(msg("Running {tool}", { tool: toolName }))
      : resolve(msg("Running tool"));
  }
  if (status === "error") {
    if (item.status === "cancelled") {
      return toolName
        ? resolve(msg("Cancelled {tool}", { tool: toolName }))
        : resolve(msg("Cancelled tool"));
    }
    if (item.status === "interrupted") {
      return toolName
        ? resolve(msg("Stopped {tool}", { tool: toolName }))
        : resolve(msg("Stopped tool"));
    }
    return toolName
      ? resolve(msg("Failed {tool}", { tool: toolName }))
      : resolve(msg("Tool call failed"));
  }
  return toolName ? resolve(msg("Ran {tool}", { tool: toolName })) : resolve(msg("Ran tool"));
}

function formatRemainingToolArgs(input: unknown, coveredReadPath: string | undefined) {
  const lines = toolCallLines({ args: input });
  if (!lines.args) return lines.argsText ?? undefined;

  // Remove only the scalar path already represented by the heading. Other inputs,
  // including alternate paths and nested path lists, remain in the receipt.
  const raw = coveredReadPath ? asRecord(input) : undefined;
  return lines.args
    .filter(([key]) => {
      const value = raw?.[key];
      return (
        typeof value !== "string" ||
        value.trim() !== coveredReadPath ||
        collectToolFilePaths({ [key]: value }).length === 0
      );
    })
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

export function mapDynamicToolStep(
  item: Extract<ExecutionTraceTurnItem, { type: "dynamic_tool" }>,
  status: ToolTraceStatus,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const history = mapHistoryTrace(resolveExodusMcpToolId(item.toolName), item, resolve);
  const { kind, bucket } = history
    ? { kind: history.kind, bucket: history.kind }
    : resolveDynamicToolKind(item);
  const providerLabel = resolveProviderToolLabel(item, status, resolve);
  const readPaths =
    providerLabel === undefined && kind === "read"
      ? item.viewedImagePath
        ? [item.viewedImagePath]
        : collectToolFilePaths(item.input)
      : [];
  const firstReadPath = readPaths[0];
  const label =
    providerLabel ??
    (firstReadPath
      ? resolveReadLabel(
          formatWorkspaceRelativePath(firstReadPath, options.workspaceRoot),
          readPaths.length - 1,
          status,
          resolve,
        )
      : resolveDynamicToolLabel(item, kind, status, resolve));
  const detail = history ? history.detail : formatRemainingToolArgs(item.input, firstReadPath);
  const monoOutput = turnItemOutputText(item) ?? undefined;

  return {
    item,
    bucket,
    status,
    step: {
      id: item.id,
      kind,
      label,
      ...(detail ? { detail } : {}),
      ...(monoOutput !== undefined ? { monoOutput } : {}),
      ...(history && status !== "running" && turnItemNeedsDetailFetch(item)
        ? {
            historyDetailRequest: {
              threadId: item.threadId,
              itemId: item.id,
              revision: turnItemDetailRevision(item),
            },
          }
        : {}),
      ...(history && options.onOpenHistoryLink
        ? { onOpenHistoryLink: options.onOpenHistoryLink }
        : {}),
      ...(history?.citations != null ? { historyCitations: history.citations } : {}),
      status,
    },
  };
}

export function mapSubagentStep(
  item: Extract<ExecutionTraceTurnItem, { type: "subagent" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const title = item.title?.trim();
  let label: string;
  if (status === "running") {
    label = title
      ? resolve(msg("Running worker: {title}", { title }))
      : resolve(msg("Running worker"));
  } else if (status === "error") {
    if (item.status === "cancelled") {
      label = title
        ? resolve(msg("Cancelled worker: {title}", { title }))
        : resolve(msg("Worker cancelled"));
    } else if (item.status === "interrupted") {
      label = title
        ? resolve(msg("Stopped worker: {title}", { title }))
        : resolve(msg("Worker stopped"));
    } else {
      label = title
        ? resolve(msg("Worker failed: {title}", { title }))
        : resolve(msg("Worker failed"));
    }
  } else {
    label = title ? resolve(msg("Delegated: {title}", { title })) : resolve(msg("Delegated work"));
  }

  const detail = item.progress?.trim() || item.prompt.trim() || undefined;
  const monoOutput = item.result?.trim() ? item.result.trim() : undefined;

  return {
    item,
    bucket: "delegate",
    status,
    step: {
      id: item.id,
      kind: "delegate",
      label,
      ...(detail ? { detail } : {}),
      ...(monoOutput !== undefined ? { monoOutput } : {}),
      status,
    },
  };
}

export function mapCheckpointStep(
  item: Extract<ExecutionTraceTurnItem, { type: "checkpoint" }>,
  status: ToolTraceStatus,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const fileCount = item.filesTotal?.count ?? item.files.length;
  const additions =
    item.filesTotal?.additions ?? item.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions =
    item.filesTotal?.deletions ?? item.files.reduce((sum, file) => sum + file.deletions, 0);

  const label =
    status === "running"
      ? fileCount > 0
        ? resolve(
            msg("Saving checkpoint ({count, plural, one {{count} file} other {{count} files}})", {
              count: fileCount,
            }),
          )
        : resolve(msg("Saving checkpoint"))
      : status === "error"
        ? item.status === "cancelled"
          ? resolve(msg("Checkpoint cancelled"))
          : item.status === "interrupted"
            ? resolve(msg("Checkpoint interrupted"))
            : resolve(msg("Checkpoint failed"))
        : fileCount > 0
          ? resolve(
              msg("Checkpoint ({count, plural, one {{count} file} other {{count} files}})", {
                count: fileCount,
              }),
            )
          : resolve(msg("Checkpoint saved"));

  const detail =
    item.files.length > 0
      ? item.files
          .map((file) => {
            const path = formatWorkspaceRelativePath(file.path, options.workspaceRoot);
            return file.additions > 0 || file.deletions > 0
              ? `${path} (+${file.additions} -${file.deletions})`
              : path;
          })
          .join("\n")
      : fileCount > 0 && (additions > 0 || deletions > 0)
        ? `+${additions} -${deletions}`
        : undefined;

  const canAct = status === "done";
  const firstPath = item.files[0]?.path;
  const action =
    canAct && options.onOpenDiff
      ? {
          actionLabel: resolve(msg("View diff")),
          onAction: () =>
            options.onOpenDiff!({
              item,
              ...(firstPath !== undefined ? { path: firstPath } : {}),
            }),
        }
      : canAct && options.onOpenFile && firstPath !== undefined
        ? { actionLabel: resolve(msg("Open file")), onAction: () => options.onOpenFile!(firstPath) }
        : undefined;

  return {
    item,
    bucket: "checkpoint",
    status,
    step: {
      id: item.id,
      kind: "edit",
      label,
      ...(detail ? { detail } : {}),
      ...(action ? { actionLabel: action.actionLabel, onAction: action.onAction } : {}),
      status,
    },
  };
}

export function mapTodoListStep(
  item: Extract<ExecutionTraceTurnItem, { type: "todo_list" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ProjectedStepEntry {
  const total = item.steps.length;
  const doneCount = item.steps.filter((step) => step.status === "completed").length;
  const label =
    status === "running"
      ? total > 0
        ? resolve(msg("Updating task list ({done}/{total})", { done: doneCount, total }))
        : resolve(msg("Updating task list"))
      : status === "error"
        ? item.status === "cancelled"
          ? resolve(msg("Task list update cancelled"))
          : item.status === "interrupted"
            ? resolve(msg("Task list update interrupted"))
            : resolve(msg("Task list update failed"))
        : total > 0
          ? resolve(msg("Updated task list ({done}/{total})", { done: doneCount, total }))
          : resolve(msg("Updated task list"));

  const lines: string[] = [];
  if (item.explanation?.trim()) lines.push(item.explanation.trim());
  for (const todo of item.steps) {
    const marker = todo.status === "completed" ? "[x]" : todo.status === "running" ? "[~]" : "[ ]";
    lines.push(`${marker} ${todo.text}`);
  }
  const detail = lines.length > 0 ? lines.join("\n") : undefined;

  return {
    item,
    bucket: "todo",
    status,
    step: { id: item.id, kind: "thinking", label, ...(detail ? { detail } : {}), status },
  };
}
