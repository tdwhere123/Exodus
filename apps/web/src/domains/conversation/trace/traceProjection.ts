import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import { formatDuration } from "@exodus/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import {
  isExecutionTraceItem,
  projectExecutionStep,
  resolveTurnItemTraceStatus,
} from "./traceStepMapping";
import type {
  ToolTraceStatus,
  ToolTraceStep,
  ExecutionTraceTurnItem,
  TraceActionHooks,
  TraceDiffTarget,
} from "./traceTypes";

export { resolveTurnItemTraceStatus, type ExecutionTraceTurnItem, type TraceDiffTarget };

export interface TraceProjectionOptions extends TraceActionHooks {
  readonly nowMs?: number | undefined;
  readonly resolve?: MessageResolver | undefined;
}

export interface ProjectedToolTraceGroup {
  readonly id: string;
  readonly summary: string;
  readonly summaryStep?: ToolTraceStep;
  readonly status: ToolTraceStatus;
  readonly durationLabel?: string | undefined;
  readonly steps: readonly ToolTraceStep[];
  readonly items: readonly ExecutionTraceTurnItem[];
  readonly hasFailure: boolean;
  readonly isStreaming: boolean;
}

export function groupConsecutiveExecutionItems(
  items: readonly OrchestrationV2TurnItem[],
): readonly (readonly ExecutionTraceTurnItem[])[] {
  const groups: ExecutionTraceTurnItem[][] = [];
  let current: ExecutionTraceTurnItem[] = [];

  for (const item of items) {
    if (isExecutionTraceItem(item)) {
      current.push(item);
    } else if (current.length > 0) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function summarizeTraceGroup(steps: readonly ToolTraceStep[], resolve: MessageResolver) {
  const primary =
    steps.findLast((step) => step.status === "running" && !step.phase) ??
    steps.findLast((step) => step.status === "running") ??
    steps.findLast((step) => step.status === "error" && !step.phase) ??
    steps.findLast((step) => step.phase);
  const calls = steps.filter((step) => step.call);
  if (!primary && calls.length > 1) {
    return { summary: resolve(msg("Tool calls")) + " · " + calls.length };
  }
  const summaryStep = primary ?? calls[0] ?? steps.at(-1)!;
  return { summary: summaryStep.label, summaryStep };
}

function computeGroupDurationLabel(
  items: readonly ExecutionTraceTurnItem[],
  groupStatus: ToolTraceStatus,
  nowMs: number | undefined,
  resolve: MessageResolver,
): string | undefined {
  let minStartMs: number | null = null;
  let maxEndMs: number | null = null;

  for (const item of items) {
    if (item.startedAt !== null) {
      const startMs = DateTime.toEpochMillis(item.startedAt);
      if (minStartMs === null || startMs < minStartMs) minStartMs = startMs;
    }
    const endMs = DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
    if (maxEndMs === null || endMs > maxEndMs) maxEndMs = endMs;
  }

  if (minStartMs === null) return undefined;
  const resolvedEnd =
    groupStatus === "running" && nowMs !== undefined
      ? Math.max(nowMs, maxEndMs ?? minStartMs)
      : maxEndMs;
  if (resolvedEnd === null || resolvedEnd <= minStartMs) return undefined;
  return formatDuration(resolvedEnd - minStartMs, resolve);
}

function projectExecutionRun(
  executionItems: readonly ExecutionTraceTurnItem[],
  options: TraceProjectionOptions,
): ProjectedToolTraceGroup | null {
  if (executionItems.length === 0) return null;
  const resolve = options.resolve ?? m;
  const steps = executionItems.map((item) => {
    const step = projectExecutionStep(item, options, resolve);
    if (!step.call || !item.startedAt || !item.completedAt) return step;
    const elapsed =
      DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt);
    return elapsed > 0 ? { ...step, durationLabel: formatDuration(elapsed, resolve) } : step;
  });
  const isStreaming = steps.some((step) => step.status === "running");
  const hasFailure = steps.some((step) => step.status === "error");
  const status: ToolTraceStatus = isStreaming ? "running" : hasFailure ? "error" : "done";
  const durationLabel = computeGroupDurationLabel(executionItems, status, options.nowMs, resolve);

  return {
    id: executionItems[0]!.id,
    ...summarizeTraceGroup(steps, resolve),
    status,
    ...(durationLabel !== undefined ? { durationLabel } : {}),
    steps,
    items: executionItems,
    hasFailure,
    isStreaming,
  };
}

export function projectTurnItemsToToolTrace(
  items: readonly OrchestrationV2TurnItem[],
  options: TraceProjectionOptions = {},
): ProjectedToolTraceGroup | null {
  return projectExecutionRun(items.filter(isExecutionTraceItem), options);
}

export function projectExecutionTraceGroups(
  items: readonly OrchestrationV2TurnItem[],
  options: TraceProjectionOptions = {},
): readonly ProjectedToolTraceGroup[] {
  const groups: ProjectedToolTraceGroup[] = [];
  for (const run of groupConsecutiveExecutionItems(items)) {
    const projected = projectExecutionRun(run, options);
    if (projected) groups.push(projected);
  }
  return groups;
}
