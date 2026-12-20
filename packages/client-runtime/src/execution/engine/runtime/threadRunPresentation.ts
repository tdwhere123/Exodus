import {
  type OrchestrationV2LimitRecovery,
  type OrchestrationV2NotificationSource,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderGoal,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { backgroundWorkHoldsCompletion } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import { latestRootProviderFailure } from "@exodus/shared/orchestrationV2ThreadError";
import { formatDuration } from "@exodus/shared/orchestrationTiming";
import * as DateTime from "effect/DateTime";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import {
  threadRuntimeIsActive,
  type ThreadStructure,
  type ThreadStructureRuntime,
  type ThreadStructureTurnItem,
} from "../projection/models.ts";
import { commandDisplayText } from "../../work-log/commandLabel.ts";
import { formatSubagentDisplayTitle } from "../subagents/subagentDisplay.ts";
import {
  deriveThreadStructureRuntime,
  INTERRUPTIBLE_RUN_STATUSES,
  presentedLatestRun,
} from "./threadExecution.ts";

export interface UsageLimitNoticeRows {
  readonly itemIds: ReadonlySet<ThreadStructureTurnItem["id"]>;
  /** Hidden only when its text reads as the provider's limit message; see PROVIDER_LIMIT_NOTICE. */
  readonly providerNoticeItemId: ThreadStructureTurnItem["id"] | null;
}

// Claude Code's own limit messages, such as "You've hit your 5-hour limit · resets 7:10am".
const PROVIDER_LIMIT_NOTICE =
  /^(?:You[’']ve hit your (?:(?:5-hour|session|weekly|usage) )?limit|You[’']re out of extra usage|Claude AI usage limit reached)(?: · resets (?:[1-9]|1[0-2])(?::[0-5]\d)?(?:am|pm)(?: \([A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*\))?)?\.?$/i;

/**
 * The timeline rows that repeat a usage-limit pause while its recovery notice shows: the run's
 * limit failure, Claude's pause notices, and the provider's own limit message. They return to
 * history once another run executes.
 */
export function deriveUsageLimitNoticeRows(
  projection: ThreadStructure,
): UsageLimitNoticeRows | null {
  const runtime = deriveThreadStructureRuntime(projection);
  const run = presentedLatestRun(projection);
  if (runtime?.status !== "failed" || runtime.lastErrorClass !== "usage_limit" || run === null) {
    return null;
  }
  const failure = latestRootProviderFailure(run, projection.turnItems);
  const itemIds = new Set<ThreadStructureTurnItem["id"]>();
  let failedProviderTurnId: ThreadStructureTurnItem["providerTurnId"] = null;
  for (const item of projection.turnItems) {
    if (item.runId !== run.id) continue;
    if (
      item.type === "error" &&
      item.status === "failed" &&
      item.nodeId === run.rootNodeId &&
      item.failure.class === "usage_limit"
    ) {
      itemIds.add(item.id);
      if (item.failure === failure) failedProviderTurnId = item.providerTurnId;
    }
  }
  let providerNotice: ThreadStructureTurnItem | null = null;
  if (failedProviderTurnId !== null) {
    for (const item of projection.turnItems) {
      if (item.runId !== run.id || item.providerTurnId !== failedProviderTurnId) continue;
      if (
        item.type === "system_notice" &&
        item.nodeId === run.rootNodeId &&
        item.parentItemId === null &&
        item.nativeItemRef?.driver === "claudeAgent" &&
        item.nativeItemRef.nativeId?.startsWith(`usage-limit:${failedProviderTurnId}:`) === true
      ) {
        itemIds.add(item.id);
      }
      if (
        item.type === "assistant_message" &&
        item.parentItemId === null &&
        (providerNotice === null || item.ordinal > providerNotice.ordinal)
      ) {
        providerNotice = item;
      }
    }
  }
  return { itemIds, providerNoticeItemId: providerNotice?.id ?? null };
}

export function withoutUsageLimitNoticeRows<
  Row extends OrchestrationV2ThreadProjection["visibleTurnItems"][number],
>(rows: ReadonlyArray<Row>, notice: UsageLimitNoticeRows | null): ReadonlyArray<Row> {
  if (notice === null) return rows;
  const hidden = ({ item }: Row) =>
    notice.itemIds.has(item.id) ||
    (item.id === notice.providerNoticeItemId &&
      item.type === "assistant_message" &&
      PROVIDER_LIMIT_NOTICE.test(item.text.trim()));
  return rows.some(hidden) ? rows.filter((row) => !hidden(row)) : rows;
}

/** Whether a usage-limit recovery holds the thread's snooze, so its notice offers Wake now. */
export function limitRecoveryOwnsSnooze(input: {
  readonly runId: RunId | null | undefined;
  readonly resetAt: string | null | undefined;
  readonly recovery: OrchestrationV2LimitRecovery | null | undefined;
  readonly snoozedUntil: string | null | undefined;
}): boolean {
  const { runId, resetAt, recovery, snoozedUntil } = input;
  return (
    recovery?.snooze === true &&
    runId != null &&
    recovery.runId === runId &&
    resetAt != null &&
    recovery.resetAt === resetAt &&
    snoozedUntil != null &&
    Date.parse(snoozedUntil) === Date.parse(resetAt)
  );
}

export function threadRuntimeHasInterruptibleRun(
  runtime: ThreadStructureRuntime | null | undefined,
): boolean {
  return (
    threadRuntimeIsActive(runtime) &&
    runtime?.activeRunId !== null &&
    runtime?.activeRunId !== undefined
  );
}

type BackgroundWorkKind = OrchestrationV2PendingBackgroundTask["kind"];

const BACKGROUND_WORK_KINDS: Record<
  BackgroundWorkKind,
  { readonly order: number; readonly singular: string; readonly count: string }
> = {
  subagent: {
    order: 0,
    singular: msg("subagent"),
    count: msg("{count, plural, one {{count} subagent} other {{count} subagents}}"),
  },
  command: {
    order: 1,
    singular: msg("command"),
    count: msg("{count, plural, one {{count} command} other {{count} commands}}"),
  },
  monitor: {
    order: 2,
    singular: msg("monitor"),
    count: msg("{count, plural, one {{count} monitor} other {{count} monitors}}"),
  },
  background_task: {
    order: 3,
    singular: msg("background task"),
    count: msg("{count, plural, one {{count} background task} other {{count} background tasks}}"),
  },
};

export interface RunStopPresentation {
  /** `unresponsive`: the provider did not confirm the stop in time, so Force stop is offered. */
  readonly state: "stopping" | "unresponsive";
  readonly runId: ThreadStructure["runs"][number]["id"];
  readonly requestedAt: string;
  /** The run already ended; the Stop targeted its background work. */
  readonly background: boolean;
}

/**
 * A Stop the provider has not finished yet. It stays `stopping` while the agent winds down,
 * since some providers confirm the request before the turn actually ends. On a run that
 * already ended, only an unanswered Stop of its background work counts.
 */
export function presentRunStop(
  projection: Pick<ThreadStructure, "runs" | "turnItems">,
): RunStopPresentation | null {
  let active: ThreadStructure["runs"][number] | null = null;
  let latest: ThreadStructure["runs"][number] | null = null;
  for (const candidate of projection.runs) {
    // Queued follow-ups never ran, so they hold no Stop of their own.
    if (candidate.status !== "queued" && candidate.ordinal > (latest?.ordinal ?? -1))
      latest = candidate;
    if (
      INTERRUPTIBLE_RUN_STATUSES.has(candidate.status) &&
      candidate.ordinal > (active?.ordinal ?? -1)
    )
      active = candidate;
  }
  const run = active ?? latest;
  if (run === null) return null;
  let request:
    | Extract<ThreadStructure["turnItems"][number], { type: "run_interrupt_request" }>
    | undefined;
  for (const item of projection.turnItems) {
    if (item.runId !== run.id) continue;
    if (item.type === "run_interrupt_result") return null;
    if (item.type === "run_interrupt_request") request = item;
  }
  if (request === undefined || (active === null && request.unresponsiveAt === undefined))
    return null;
  return {
    state: request.unresponsiveAt === undefined ? "stopping" : "unresponsive",
    runId: run.id,
    requestedAt: DateTime.formatIso(request.startedAt ?? request.updatedAt),
    background: active === null,
  };
}

export interface PendingBackgroundWorkItem {
  readonly taskId: string;
  readonly kind: BackgroundWorkKind;
  readonly label: string;
  readonly childThreadId: ThreadId | undefined;
}

export interface PendingBackgroundWorkPresentation {
  readonly title: string;
  readonly items: ReadonlyArray<PendingBackgroundWorkItem>;
  readonly waiting: boolean;
}

function joinWithAnd(parts: ReadonlyArray<string>, resolve: MFunctionType): string {
  if (parts.length <= 1) return parts.join("");
  return resolve(
    msg("{items} and {last}", { items: parts.slice(0, -1).join(", "), last: parts.at(-1)! }),
  );
}

// The Claude adapter forces a stuck query closed after 10 seconds.
export const BACKGROUND_WORK_STOP_RETRY_AFTER_MS = 10_000;

export interface BackgroundWorkStopRequest {
  readonly threadKey: string;
  readonly taskIds: ReadonlyArray<string>;
  readonly retryAt: number | null;
}

/** Acceptance does not end the tasks, so an accepted Stop stays pending while they are listed. */
export function isBackgroundWorkStopPending(
  request: BackgroundWorkStopRequest | null,
  threadKey: string,
  tasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>,
  retryExpired: boolean,
): boolean {
  if (request === null || request.threadKey !== threadKey || retryExpired) return false;
  return request.retryAt === null || tasks.some((task) => request.taskIds.includes(task.taskId));
}

export function presentPendingBackgroundWork(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  resolve: MFunctionType = mFallback,
): PendingBackgroundWorkPresentation | null {
  if (tasks.length === 0) return null;
  const waiting = backgroundWorkHoldsCompletion(tasks);
  const items = tasks
    .map((task): PendingBackgroundWorkItem => {
      const description = task.description?.trim();
      const label =
        description === undefined
          ? undefined
          : task.kind === "subagent"
            ? formatSubagentDisplayTitle(description).trim()
            : task.kind === "command" || task.kind === "monitor"
              ? commandDisplayText(description)
              : description;
      return {
        taskId: task.taskId,
        kind: task.kind,
        label:
          label === undefined || label.length === 0
            ? resolve(BACKGROUND_WORK_KINDS[task.kind].singular)
            : label,
        childThreadId: task.kind === "subagent" ? task.childThreadId : undefined,
      };
    })
    // `map` returned a new array; Hermes has no `toSorted`.
    .sort(
      (left, right) =>
        BACKGROUND_WORK_KINDS[left.kind].order - BACKGROUND_WORK_KINDS[right.kind].order,
    );
  const [only] = items;
  if (items.length === 1 && only !== undefined) {
    const noun = resolve(BACKGROUND_WORK_KINDS[only.kind].singular);
    const named = only.label !== noun;
    const title = named
      ? waiting
        ? resolve(msg("Waiting · {label}", { label: only.label }))
        : resolve(msg("Running · {label}", { label: only.label }))
      : backgroundWorkSingleTitle(only.kind, waiting, resolve);
    return { title, items, waiting };
  }
  const counts = new Map<BackgroundWorkKind, number>();
  for (const item of items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const groups = joinWithAnd(
    Array.from(counts, ([kind, count]) => resolve(BACKGROUND_WORK_KINDS[kind].count, { count })),
    resolve,
  );
  return {
    title: waiting
      ? resolve(msg("Waiting on {groups}", { groups }))
      : resolve(msg("Running {groups}", { groups })),
    items,
    waiting,
  };
}

function backgroundWorkSingleTitle(
  kind: BackgroundWorkKind,
  waiting: boolean,
  resolve: MFunctionType,
): string {
  switch (kind) {
    case "subagent":
      return waiting ? resolve(msg("Waiting on a subagent")) : resolve(msg("Running a subagent"));
    case "command":
      return waiting ? resolve(msg("Waiting on a command")) : resolve(msg("Running a command"));
    case "monitor":
      return waiting ? resolve(msg("Waiting on a monitor")) : resolve(msg("Running a monitor"));
    case "background_task":
      return waiting
        ? resolve(msg("Waiting on a background task"))
        : resolve(msg("Running a background task"));
  }
}

export interface ProviderGoalPresentation {
  readonly title: string;
  readonly objective: string;
  readonly usage: string | null;
  readonly canResume: boolean;
}

const PROVIDER_GOAL_TITLES: Record<OrchestrationV2ProviderGoal["status"], string> = {
  active: msg("Pursuing goal"),
  paused: msg("Goal paused"),
  blocked: msg("Goal blocked"),
  usage_limited: msg("Goal hit a usage limit"),
  budget_limited: msg("Goal reached its token budget"),
  complete: msg("Goal complete"),
};

function formatGoalTokens(tokens: number): string {
  if (tokens < 1_000) return `${tokens}`;
  const thousands = Math.round(tokens / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

export function presentProviderGoal(
  goal: OrchestrationV2ProviderGoal,
  working: boolean,
  resolve: MFunctionType = mFallback,
): ProviderGoalPresentation {
  const usage: Array<string> = [];
  if (goal.tokensUsed !== undefined && goal.tokensUsed > 0) {
    usage.push(
      goal.tokenBudget == null
        ? resolve(msg("{used} tokens", { used: formatGoalTokens(goal.tokensUsed) }))
        : resolve(
            msg("{used} / {budget} tokens", {
              used: formatGoalTokens(goal.tokensUsed),
              budget: formatGoalTokens(goal.tokenBudget),
            }),
          ),
    );
  }
  if (goal.timeUsedSeconds !== undefined && goal.timeUsedSeconds >= 60) {
    usage.push(formatDuration(goal.timeUsedSeconds * 1_000));
  }
  if (goal.checks !== undefined && goal.checks > 0) {
    usage.push(
      resolve(
        msg("{count, plural, one {{count} check} other {{count} checks}}", { count: goal.checks }),
      ),
    );
  }
  return {
    title:
      goal.status === "active" && !working
        ? resolve(msg("Goal set"))
        : resolve(PROVIDER_GOAL_TITLES[goal.status]),
    objective: goal.objective,
    usage: usage.length === 0 ? null : usage.join(" · "),
    canResume: goal.status !== "active" && goal.status !== "complete",
  };
}

export function notificationChildThreadId(
  source: OrchestrationV2NotificationSource,
): ThreadId | undefined {
  switch (source.kind) {
    case "subagent":
    case "delegated_task":
      return source.childThreadId;
    case "command":
    case "monitor":
    case "background_task":
    case "system":
      return undefined;
    default:
      source satisfies never;
      return undefined;
  }
}
