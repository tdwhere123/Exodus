import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import { formatDuration } from "@exodus/shared/orchestrationTimingCopy";
import { collectToolFilePaths } from "@exodus/shared/toolActivity";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

import type { ToolTraceStatus, ToolTraceStep } from "./ConversationToolTrace";
import {
  isExecutionTraceItem,
  projectExecutionStep,
  resolveTurnItemTraceStatus,
} from "./traceStepMapping";
import type {
  ExecutionTraceTurnItem,
  ProjectedStepEntry,
  SummaryBucket,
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

function bucketCount(bucket: SummaryBucket, entries: readonly ProjectedStepEntry[]): number {
  if (bucket !== "edit") return entries.length;
  const distinctFiles = new Set<string>();
  let fallbackCount = 0;
  for (const entry of entries) {
    if (entry.item.type === "file_change") {
      distinctFiles.add(entry.item.fileName);
    } else if (entry.item.type === "dynamic_tool") {
      const paths = collectToolFilePaths(entry.item.input);
      if (paths.length > 0) {
        for (const path of paths) distinctFiles.add(path);
      } else {
        fallbackCount += 1;
      }
    } else {
      fallbackCount += 1;
    }
  }
  return distinctFiles.size + fallbackCount;
}

function bucketClause(
  bucket: SummaryBucket,
  count: number,
  active: boolean,
  resolve: MessageResolver,
): string {
  switch (bucket) {
    case "thinking":
      return active
        ? resolve(msg("Thinking"))
        : count === 1
          ? resolve(msg("Thought", { $context: "noun, a reasoning step" }))
          : resolve(msg("Thought (×{count})", { count }));
    case "read":
      return active
        ? resolve(
            msg("{count, plural, one {Reading {count} file} other {Reading {count} files}}", {
              count,
            }),
          )
        : resolve(
            msg("{count, plural, one {Read {count} file} other {Read {count} files}}", { count }),
          );
    case "edit":
      return active
        ? resolve(
            msg("{count, plural, one {Editing {count} file} other {Editing {count} files}}", {
              count,
            }),
          )
        : resolve(
            msg("{count, plural, one {Edited {count} file} other {Edited {count} files}}", {
              count,
            }),
          );
    case "command":
      return active
        ? resolve(
            msg("{count, plural, one {Running {count} command} other {Running {count} commands}}", {
              count,
            }),
          )
        : resolve(
            msg("{count, plural, one {Ran {count} command} other {Ran {count} commands}}", {
              count,
            }),
          );
    case "search":
      return active
        ? resolve(
            msg("{count, plural, =1 {Searching} other {Running {count} searches}}", { count }),
          )
        : resolve(
            msg("{count, plural, one {Searched {count} time} other {Searched {count} times}}", {
              count,
            }),
          );
    case "delegate":
      return active
        ? resolve(
            msg("{count, plural, one {Running {count} worker} other {Running {count} workers}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {Delegated {count} worker} other {Delegated {count} workers}}",
              {
                count,
              },
            ),
          );
    case "checkpoint":
      return active
        ? resolve(
            msg("{count, plural, =1 {Saving checkpoint} other {Saving {count} checkpoints}}", {
              count,
            }),
          )
        : resolve(
            msg(
              "{count, plural, one {Saved {count} checkpoint} other {Saved {count} checkpoints}}",
              {
                count,
              },
            ),
          );
    case "todo":
      return active
        ? resolve(msg("Updating task list"))
        : resolve(
            msg("{count, plural, =1 {Updated task list} other {Updated task list {count} times}}", {
              count,
            }),
          );
    case "tool":
      return active
        ? resolve(
            msg("{count, plural, one {Running {count} tool} other {Running {count} tools}}", {
              count,
            }),
          )
        : resolve(
            msg("{count, plural, one {Used {count} tool} other {Used {count} tools}}", { count }),
          );
  }
}

const BUCKET_PRIORITY: Readonly<Record<SummaryBucket, number>> = {
  command: 0,
  edit: 0,
  delegate: 0,
  checkpoint: 1,
  read: 1,
  search: 1,
  todo: 2,
  tool: 2,
  thinking: 3,
};

function joinSummaryClauses(clauses: readonly string[], resolve: MessageResolver): string {
  if (clauses.length === 0) return "";
  if (clauses.length === 1) return clauses[0]!;
  if (clauses.length === 2) {
    return resolve(msg("{first} and {second}", { first: clauses[0]!, second: clauses[1]! }));
  }
  return resolve(
    msg("{items}, and {last}", {
      items: clauses.slice(0, -1).join(", "),
      last: clauses.at(-1)!,
    }),
  );
}

function summarizeTraceGroup(
  entries: readonly ProjectedStepEntry[],
  isStreaming: boolean,
  resolve: MessageResolver,
): string {
  // A finished read, a queued operation and a failed write are not three
  // running actions. The adjacent receipt accounts for non-success outcomes.
  const current = entries.filter(({ status, step }) =>
    isStreaming ? status === "running" && !step.phase : status === "done",
  );
  if (current.length === 0) {
    const paused = entries.findLast(({ status }) => status === "running");
    return paused?.step.label ?? entries.at(-1)?.step.label ?? resolve(msg("Tool activity"));
  }
  const nonThinking = current.filter((entry) => entry.bucket !== "thinking");
  const targetEntries = nonThinking.length > 0 ? nonThinking : current;
  const groups = new Map<SummaryBucket, ProjectedStepEntry[]>();

  for (const entry of targetEntries) {
    const existing = groups.get(entry.bucket);
    if (existing) existing.push(entry);
    else groups.set(entry.bucket, [entry]);
  }

  const summarized = [...groups].map(([bucket, bucketEntries], index) => {
    const count = bucketCount(bucket, bucketEntries);
    return {
      index,
      count: bucketEntries.length,
      priority: BUCKET_PRIORITY[bucket],
      label: bucketClause(bucket, count, isStreaming, resolve),
    };
  });

  const selected = [...summarized]
    .sort((left, right) => left.priority - right.priority || left.index - right.index)
    .slice(0, 2)
    .sort((left, right) => left.index - right.index);

  const labels = selected.map((group) => group.label);
  const coveredItems = selected.reduce((sum, group) => sum + group.count, 0);
  const remaining = targetEntries.length - coveredItems;
  if (remaining > 0) {
    labels.push(
      isStreaming
        ? resolve(
            msg(
              "{count, plural, one {Running {count} other action} other {Running {count} other actions}}",
              { count: remaining },
            ),
          )
        : resolve(
            msg(
              "{count, plural, one {Performed {count} other action} other {Performed {count} other actions}}",
              { count: remaining },
            ),
          ),
    );
  }

  const normalized = labels.map((label, index) =>
    index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1),
  );
  return joinSummaryClauses(normalized, resolve);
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
  const entries = executionItems.map((item) => projectExecutionStep(item, options, resolve));
  const isStreaming = entries.some((entry) => entry.status === "running");
  const hasFailure = entries.some((entry) => entry.status === "error");
  const status: ToolTraceStatus = isStreaming ? "running" : hasFailure ? "error" : "done";
  const summary = summarizeTraceGroup(entries, isStreaming, resolve);
  const durationLabel = computeGroupDurationLabel(executionItems, status, options.nowMs, resolve);

  return {
    id: executionItems[0]!.id,
    summary,
    status,
    ...(durationLabel !== undefined ? { durationLabel } : {}),
    steps: entries.map((entry) => entry.step),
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
