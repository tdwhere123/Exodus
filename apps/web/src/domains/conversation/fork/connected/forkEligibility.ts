import { canReadRegisteredProject } from "@exodus/client-runtime/protocol/projection";
import { selectBotById } from "@exodus/client-runtime/bot";
import { selectForkById } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ExecutionRun } from "@exodus/contracts/execution";
import type {
  BindingId,
  BotId,
  ConversationId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";

import { formatForkDisabledReason, type ForkCutPointDisabledReason } from "./forkOutcomes";

export interface ForkCutPointEligibilityInput {
  readonly domainState: DomainProjectionState;
  readonly originConversationId: ConversationId;
  readonly originBindingId?: BindingId | null | undefined;
  readonly item?: TimelineWindowItem | null | undefined;
  readonly targetProjectId?: ProjectId | null | undefined;
  readonly originRun?: Pick<ExecutionRun, "id" | "status" | "completedAt"> | null | undefined;
  readonly threadRuns?:
    | ReadonlyArray<Pick<ExecutionRun, "id" | "status" | "ordinal" | "completedAt">>
    | undefined;
  readonly canForkWhileSourceRunning?: boolean | undefined;
  readonly hasNativeCutBoundary?: boolean | undefined;
}

export type ForkCutPointEligibilityResult =
  | {
      readonly eligible: true;
      readonly canNativeFork: true;
      readonly requiresSummaryContinuation: false;
      readonly reason: null;
      readonly disabledMessage: null;
      readonly botId: BotId;
      readonly originConversationId: ConversationId;
      readonly originBindingId: BindingId;
      readonly originThreadId: ThreadId;
      readonly originProjectId: ProjectId | null;
      readonly targetProjectId: ProjectId | null;
      readonly originCutRunId: RunId;
      readonly originTurnItemId: TurnItemId;
      readonly originDisplayOrder: number;
    }
  | {
      readonly eligible: false;
      readonly canNativeFork: false;
      readonly requiresSummaryContinuation: boolean;
      readonly reason: ForkCutPointDisabledReason;
      readonly disabledMessage: string;
      readonly botId: BotId | null;
      readonly originConversationId: ConversationId;
      readonly originBindingId: BindingId | null;
      readonly originProjectId: ProjectId | null;
      readonly targetProjectId: ProjectId | null;
      readonly hasTargetProjectGrant: boolean;
    };

const ACTIVE_RUN_STATUSES = new Set<ExecutionRun["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

function evaluateTurnItemCutPoint(input: ForkCutPointEligibilityInput):
  | { readonly ok: true; readonly runId: RunId; readonly item: TimelineWindowItem }
  | {
      readonly ok: false;
      readonly reason: ForkCutPointDisabledReason;
    } {
  const { item, originRun, threadRuns, canForkWhileSourceRunning, hasNativeCutBoundary } = input;
  if (item == null) return { ok: false, reason: "uncommitted_turn" };
  if (hasNativeCutBoundary === false) return { ok: false, reason: "uncommitted_turn" };

  const turn = item.item;
  if (("streaming" in turn && turn.streaming === true) || turn.status === "running") {
    return { ok: false, reason: "streaming_in_progress" };
  }
  if (turn.status !== "completed" || turn.completedAt === null) {
    return { ok: false, reason: "uncommitted_turn" };
  }
  if (turn.type !== "assistant_message" && turn.type !== "user_message") {
    return { ok: false, reason: "uncommitted_turn" };
  }
  if (
    turn.type === "assistant_message" &&
    (turn.phase === "partial_answer" || turn.phase === "commentary")
  ) {
    return { ok: false, reason: "uncommitted_turn" };
  }
  if (turn.type === "user_message" && turn.inputIntent === "steer") {
    return { ok: false, reason: "uncommitted_turn" };
  }
  if (item.runId === null || turn.runId === null || item.runId !== turn.runId) {
    return { ok: false, reason: "uncommitted_turn" };
  }

  const resolvedRun = originRun ?? threadRuns?.find((candidate) => candidate.id === item.runId);
  if (originRun !== undefined || threadRuns !== undefined) {
    if (resolvedRun == null || resolvedRun.id !== item.runId) {
      return { ok: false, reason: "uncommitted_turn" };
    }
    if (ACTIVE_RUN_STATUSES.has(resolvedRun.status)) {
      return { ok: false, reason: "streaming_in_progress" };
    }
    if (resolvedRun.status !== "completed" || resolvedRun.completedAt === null) {
      return { ok: false, reason: "uncommitted_turn" };
    }
    const resolvedOrdinal =
      "ordinal" in resolvedRun && typeof resolvedRun.ordinal === "number"
        ? resolvedRun.ordinal
        : undefined;
    if (
      threadRuns !== undefined &&
      resolvedOrdinal !== undefined &&
      canForkWhileSourceRunning !== true &&
      threadRuns.some(
        (candidate) =>
          candidate.ordinal > resolvedOrdinal && ACTIVE_RUN_STATUSES.has(candidate.status),
      )
    ) {
      return { ok: false, reason: "streaming_in_progress" };
    }
  } else if (turn.type === "user_message" && item.userRunCompleted !== true) {
    // Historical runs can be outside the live thread window. Only trust Host closure evidence.
    return { ok: false, reason: "uncommitted_turn" };
  }

  return { ok: true, runId: item.runId, item };
}

export function evaluateForkCutPointEligibility(
  input: ForkCutPointEligibilityInput,
): ForkCutPointEligibilityResult {
  const { domainState, originConversationId, item } = input;
  const originConversation = domainState.conversations[originConversationId];
  const resolvedBindingId = input.originBindingId ?? item?.bindingId ?? null;
  const binding = resolvedBindingId === null ? undefined : domainState.bindings[resolvedBindingId];
  const originProjectId = binding?.projectId ?? null;
  const targetProjectId =
    input.targetProjectId === undefined ? originProjectId : input.targetProjectId;

  const reject = (
    reason: ForkCutPointDisabledReason,
    options?: {
      readonly botId?: BotId | null;
      readonly requiresSummaryContinuation?: boolean;
      readonly hasTargetProjectGrant?: boolean;
    },
  ): ForkCutPointEligibilityResult => ({
    eligible: false,
    canNativeFork: false,
    requiresSummaryContinuation: options?.requiresSummaryContinuation ?? false,
    reason,
    disabledMessage: formatForkDisabledReason(reason),
    botId: options?.botId ?? null,
    originConversationId,
    originBindingId: binding?.bindingId ?? resolvedBindingId,
    originProjectId,
    targetProjectId,
    hasTargetProjectGrant: options?.hasTargetProjectGrant ?? false,
  });

  if (originConversation === undefined) return reject("origin_unavailable");
  if (originConversation.kind === "room") return reject("room_fork_not_supported");

  const bot = selectBotById(domainState, originConversation.botId);
  if (bot === undefined || bot.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
    return reject("bot_inactive", { botId: originConversation.botId });
  }

  const hasTargetProjectGrant =
    targetProjectId === null || canReadRegisteredProject(domainState, bot.botId, targetProjectId);

  if (
    binding === undefined ||
    binding.conversationId !== originConversationId ||
    (binding.kind !== "bot_main" && binding.kind !== "bot_fork") ||
    binding.status !== "valid" ||
    (item != null &&
      (item.bindingId !== binding.bindingId ||
        item.conversationId !== originConversationId ||
        item.threadId !== binding.threadId ||
        item.item.threadId !== binding.threadId ||
        item.bindingGeneration !== binding.generation))
  ) {
    return reject("binding_invalidated", { botId: bot.botId, hasTargetProjectGrant });
  }

  if (originConversation.kind === "fork") {
    const originFork = selectForkById(domainState, originConversationId);
    if (originFork !== null && originFork.status !== "active") {
      return reject("origin_fork_not_active", { botId: bot.botId, hasTargetProjectGrant });
    }
  }

  const cutCheck = evaluateTurnItemCutPoint(input);
  if (!cutCheck.ok) {
    return reject(cutCheck.reason, { botId: bot.botId, hasTargetProjectGrant });
  }

  if (targetProjectId !== originProjectId) {
    return reject("cross_project_requires_summary", {
      botId: bot.botId,
      requiresSummaryContinuation: true,
      hasTargetProjectGrant,
    });
  }

  if (!hasTargetProjectGrant) {
    return reject("project_grant_required", {
      botId: bot.botId,
      hasTargetProjectGrant: false,
    });
  }

  return {
    eligible: true,
    canNativeFork: true,
    requiresSummaryContinuation: false,
    reason: null,
    disabledMessage: null,
    botId: bot.botId,
    originConversationId,
    originBindingId: binding.bindingId,
    originThreadId: binding.threadId,
    originProjectId,
    targetProjectId,
    originCutRunId: cutCheck.runId,
    originTurnItemId: cutCheck.item.turnItemId,
    originDisplayOrder: cutCheck.item.displayOrder,
  };
}
