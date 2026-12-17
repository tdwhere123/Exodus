import { toolCallLines, turnItemOutputText } from "@exodus/client-runtime/execution/work-log";
import {
  resolveExodusMcpToolDefinition,
  resolveExodusMcpToolId,
} from "@exodus/shared/exodusMcpToolPresentation";
import { classifyToolActivity, collectToolFilePaths } from "@exodus/shared/toolActivity";
import { msg } from "gt-react";

import { formatWorkspaceRelativePath } from "~/domains/conversation/markdown/syntax/filePathDisplay";
import type { MessageResolver } from "~/i18n/messages";

import { mapHistoryTrace } from "./historyTraceMapping";
import type {
  ToolTraceStatus,
  ToolTraceStep,
  ExecutionTraceTurnItem,
  TraceCall,
  TraceActionHooks,
} from "./traceTypes";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function callHeading(call: TraceCall) {
  const name = call.service ? call.service + " · " + call.name : call.name;
  return { call, label: call.target ? name + " " + call.target : name };
}

function parseArguments(value: unknown) {
  if (typeof value !== "string") return undefined;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    // Partial streamed calls can end mid-argument.
    return undefined;
  }
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function dynamicCall(
  item: Extract<ExecutionTraceTurnItem, { type: "dynamic_tool" }>,
  options: TraceActionHooks,
  resolve: MessageResolver,
) {
  const raw = item.toolName?.trim();
  const qualified = raw?.match(/^mcp__(.+?)__(.+)$/i);
  let name = qualified?.[2] ?? raw;
  const server = qualified?.[1];
  let service = server === "exodus" ? undefined : (item.toolSource?.name ?? server);
  let args = asRecord(item.input);
  if (name === "exodus_mcp_call" && (!server || server === "exodus")) {
    const tool = text(args?.tool);
    const serverId = text(args?.serverId);
    if (tool && serverId) {
      name = tool;
      service = serverId;
      args = parseArguments(args?.argumentsJson);
    }
  }

  const query = text(args?.query) ?? text(args?.pattern) ?? text(args?.glob);
  const paths = item.viewedImagePath ? [item.viewedImagePath] : collectToolFilePaths(args);
  const path = paths[0];
  const target =
    query ??
    (path
      ? formatWorkspaceRelativePath(path, options.workspaceRoot) +
        (paths.length > 1 ? " +" + (paths.length - 1) : "")
      : (text(args?.target) ?? text(args?.repo) ?? text(args?.symbol)));
  return callHeading({
    name: name || item.title?.trim() || resolve(msg("Tool activity")),
    service:
      service?.toLowerCase() === "github"
        ? "GitHub"
        : service?.toLowerCase() === "codegraph"
          ? "CodeGraph"
          : service,
    qualifiedName: raw !== name ? raw : undefined,
    target,
  });
}

export function formatToolArguments(input: unknown) {
  const lines = toolCallLines({ args: input });
  return (
    lines.args?.map(([key, value]) => `${key}: ${value}`).join("\n") ?? lines.argsText ?? undefined
  );
}

export function mapDynamicToolStep(
  item: Extract<ExecutionTraceTurnItem, { type: "dynamic_tool" }>,
  status: ToolTraceStatus,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ToolTraceStep {
  const history = mapHistoryTrace(resolveExodusMcpToolId(item.toolName), item, resolve);
  const heading = dynamicCall(item, options, resolve);
  const activity = classifyToolActivity({
    itemType: "dynamic_tool_call",
    data: { toolName: item.toolName },
  });
  const kind =
    history?.kind ??
    (item.viewedImagePath || activity === "read"
      ? "read"
      : activity === "file_change"
        ? "edit"
        : activity === "search"
          ? "search"
          : resolveExodusMcpToolDefinition(item.toolName, item.input)?.summaryAction === "delegate"
            ? "delegate"
            : "tool");
  const detail = history ? history.detail : formatToolArguments(item.input);
  const monoOutput = turnItemOutputText(item);
  return {
    id: item.id,
    kind,
    ...heading,
    ...(detail ? { detail } : {}),
    ...(monoOutput !== null ? { monoOutput } : {}),
    ...(history && options.onOpenHistoryLink
      ? { onOpenHistoryLink: options.onOpenHistoryLink }
      : {}),
    ...(history?.citations != null ? { historyCitations: history.citations } : {}),
    status,
  };
}

export function mapSubagentStep(
  item: Extract<ExecutionTraceTurnItem, { type: "subagent" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ToolTraceStep {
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
    id: item.id,
    kind: "delegate",
    label,
    ...(detail ? { detail } : {}),
    ...(monoOutput !== undefined ? { monoOutput } : {}),
    status,
  };
}

export function mapCheckpointStep(
  item: Extract<ExecutionTraceTurnItem, { type: "checkpoint" }>,
  status: ToolTraceStatus,
  options: TraceActionHooks,
  resolve: MessageResolver,
): ToolTraceStep {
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
    id: item.id,
    kind: "edit",
    label,
    ...(detail ? { detail } : {}),
    ...(action ? { actionLabel: action.actionLabel, onAction: action.onAction } : {}),
    status,
  };
}

export function mapTodoListStep(
  item: Extract<ExecutionTraceTurnItem, { type: "todo_list" }>,
  status: ToolTraceStatus,
  resolve: MessageResolver,
): ToolTraceStep {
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

  return { id: item.id, kind: "thinking", label, ...(detail ? { detail } : {}), status };
}
