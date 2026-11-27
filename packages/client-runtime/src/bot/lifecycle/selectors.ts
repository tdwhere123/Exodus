import {
  BotDeletionStepKinds,
  type BotArchiveImpact,
  type BotDeletionJob,
  type BotDeletionJobId,
  type BotDeletionStep,
  type BotDeletionStepKind,
} from "@exodus/contracts/bot";
import type {
  Bot,
  BotId,
  DeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RoomId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";

import { selectAllBots } from "../identity/selectors.ts";
import type { DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

export interface BotLifecycleProjectionState {
  readonly archiveImpacts: Readonly<Record<string, BotArchiveImpact>>;
  readonly deletionJobs: Readonly<Record<string, BotDeletionJob>>;
  readonly deletionStepsByJobId: Readonly<Record<string, ReadonlyArray<BotDeletionStep>>>;
}

export interface BotArchiveImpactView {
  readonly botId: BotId;
  readonly canArchive: boolean;
  readonly isMain: boolean;
  readonly isSoleActiveBot: boolean;
  readonly returnsToOnboarding: boolean;
  readonly requiresMainSuccessor: boolean;
  readonly candidateSuccessorBotIds: ReadonlyArray<BotId>;
  readonly coordinatorRoomIds: ReadonlyArray<RoomId>;
  readonly activeWorkItemIds: ReadonlyArray<WorkItemId>;
  readonly pendingRoomDeliveries: ReadonlyArray<{
    readonly deliveryId: DeliveryId;
    readonly roomId: RoomId;
  }>;
  readonly activeObservationRuleIds: ReadonlyArray<ObservationRuleId>;
  readonly exclusiveSubscriptionIds: ReadonlyArray<ObservationSubscriptionId>;
  readonly blockerCount: number;
}

export interface BotDeletionJobProgressView {
  readonly job: BotDeletionJob;
  readonly steps: ReadonlyArray<BotDeletionStep>;
  readonly totalSteps: number;
  readonly completedSteps: number;
  readonly pendingSteps: number;
  readonly failedSteps: number;
  readonly isCompleted: boolean;
  readonly isRetryable: boolean;
  readonly canResume: boolean;
  readonly currentStep: BotDeletionStepKind | null;
  readonly percentComplete: number;
}

export const emptyBotLifecycleProjectionState: BotLifecycleProjectionState = {
  archiveImpacts: {},
  deletionJobs: {},
  deletionStepsByJobId: {},
};

const stepOrder = new Map<BotDeletionStepKind, number>(
  BotDeletionStepKinds.map((kind, index) => [kind, index]),
);

function compareBots(left: Bot, right: Bot): number {
  return left.createdAt.localeCompare(right.createdAt) || left.botId.localeCompare(right.botId);
}

function compareDeletionJobs(left: BotDeletionJob, right: BotDeletionJob): number {
  return left.startedAt.localeCompare(right.startedAt) || left.jobId.localeCompare(right.jobId);
}

function sortDeletionSteps(steps: ReadonlyArray<BotDeletionStep>): ReadonlyArray<BotDeletionStep> {
  const byKind = new Map<BotDeletionStepKind, BotDeletionStep>();
  for (const step of steps) {
    byKind.set(step.stepKind, step);
  }
  return [...byKind.values()].sort(
    (left, right) => (stepOrder.get(left.stepKind) ?? 0) - (stepOrder.get(right.stepKind) ?? 0),
  );
}

export function applyBotArchiveImpact(
  state: BotLifecycleProjectionState,
  impact: BotArchiveImpact,
): BotLifecycleProjectionState {
  return {
    ...state,
    archiveImpacts: { ...state.archiveImpacts, [impact.botId]: impact },
  };
}

export function applyBotDeletionProgress(
  state: BotLifecycleProjectionState,
  job: BotDeletionJob,
  steps: ReadonlyArray<BotDeletionStep>,
): BotLifecycleProjectionState {
  const existing = state.deletionJobs[job.jobId];
  if (existing !== undefined && job.version < existing.version) {
    return state;
  }
  return {
    ...state,
    deletionJobs: { ...state.deletionJobs, [job.jobId]: job },
    deletionStepsByJobId: {
      ...state.deletionStepsByJobId,
      [job.jobId]: sortDeletionSteps(steps),
    },
  };
}

export function buildBotLifecycleProjectionState(input: {
  readonly archiveImpacts?: ReadonlyArray<BotArchiveImpact>;
  readonly deletionJobs?: ReadonlyArray<BotDeletionJob>;
  readonly deletionSteps?: ReadonlyArray<BotDeletionStep>;
}): BotLifecycleProjectionState {
  let state = emptyBotLifecycleProjectionState;
  for (const impact of input.archiveImpacts ?? []) {
    state = applyBotArchiveImpact(state, impact);
  }
  const stepsByJob = new Map<string, Array<BotDeletionStep>>();
  for (const step of input.deletionSteps ?? []) {
    const list = stepsByJob.get(step.jobId) ?? [];
    list.push(step);
    stepsByJob.set(step.jobId, list);
  }
  for (const job of input.deletionJobs ?? []) {
    state = applyBotDeletionProgress(state, job, stepsByJob.get(job.jobId) ?? []);
  }
  return state;
}

export function isOnboardingRequired(
  bots: ReadonlyArray<Bot> | Readonly<Record<string, Bot>>,
): boolean {
  const list = Array.isArray(bots) ? bots : Object.values(bots);
  return !list.some((bot) => bot.lifecycle === "active");
}

export function selectIsOnboardingRequired(state: DomainProjectionState): boolean {
  return isOnboardingRequired(state.bots);
}

export function isBotRestorable(bot: Bot): boolean {
  return bot.lifecycle === "archived" && bot.deletionBarrierAt === null;
}

export function selectArchivedBots(state: DomainProjectionState): ReadonlyArray<Bot> {
  return selectAllBots(state)
    .filter((bot) => bot.lifecycle === "archived")
    .sort(compareBots);
}

export function selectRestorableBots(state: DomainProjectionState): ReadonlyArray<Bot> {
  return selectAllBots(state).filter(isBotRestorable).sort(compareBots);
}

export function selectDeletingBots(state: DomainProjectionState): ReadonlyArray<Bot> {
  return selectAllBots(state)
    .filter((bot) => bot.lifecycle === "deleting")
    .sort(compareBots);
}

export function selectDeletedBots(state: DomainProjectionState): ReadonlyArray<Bot> {
  return selectAllBots(state)
    .filter((bot) => bot.lifecycle === "deleted")
    .sort(compareBots);
}

export function selectBotArchiveImpact(
  state: BotLifecycleProjectionState,
  botId: BotId,
): BotArchiveImpact | undefined {
  return state.archiveImpacts[botId];
}

export function selectBotArchiveImpactView(impact: BotArchiveImpact): BotArchiveImpactView {
  const candidateSuccessorBotIds: Array<BotId> = [];
  const coordinatorRoomIds: Array<RoomId> = [];
  const activeWorkItemIds: Array<WorkItemId> = [];
  const pendingRoomDeliveries: Array<{ readonly deliveryId: DeliveryId; readonly roomId: RoomId }> =
    [];
  let requiresMainSuccessor = false;

  for (const blocker of impact.blockers) {
    switch (blocker.kind) {
      case "main_bot_successor_required":
        requiresMainSuccessor = true;
        candidateSuccessorBotIds.push(...blocker.candidateBotIds);
        break;
      case "room_coordinator_assigned":
        coordinatorRoomIds.push(blocker.roomId);
        break;
      case "active_work_item":
        activeWorkItemIds.push(blocker.workItemId);
        break;
      case "pending_room_delivery":
        pendingRoomDeliveries.push({ deliveryId: blocker.deliveryId, roomId: blocker.roomId });
        break;
    }
  }

  return {
    botId: impact.botId,
    canArchive: impact.canArchive,
    isMain: impact.isMain,
    isSoleActiveBot: impact.isSoleActiveBot,
    returnsToOnboarding: impact.returnsToOnboarding,
    requiresMainSuccessor,
    candidateSuccessorBotIds,
    coordinatorRoomIds,
    activeWorkItemIds,
    pendingRoomDeliveries,
    activeObservationRuleIds: impact.activeObservationRuleIds,
    exclusiveSubscriptionIds: impact.exclusiveSubscriptionIds,
    blockerCount: impact.blockers.length,
  };
}

export function selectIncompleteDeletionJobs(
  jobsOrState:
    | ReadonlyArray<BotDeletionJob>
    | Readonly<Record<string, BotDeletionJob>>
    | BotLifecycleProjectionState,
): ReadonlyArray<BotDeletionJob> {
  const jobs = Array.isArray(jobsOrState)
    ? jobsOrState
    : "deletionJobs" in jobsOrState
      ? Object.values(jobsOrState.deletionJobs)
      : Object.values(jobsOrState);
  return jobs.filter((job) => job.status !== "completed").sort(compareDeletionJobs);
}

export function selectDeletionJobProgress(
  job: BotDeletionJob,
  steps: ReadonlyArray<BotDeletionStep>,
): BotDeletionJobProgressView {
  const orderedSteps = sortDeletionSteps(steps);
  let completedSteps = 0;
  let pendingSteps = 0;
  let failedSteps = 0;
  let firstIncomplete: BotDeletionStepKind | null = null;

  for (const step of orderedSteps) {
    if (step.status === "completed") {
      completedSteps += 1;
    } else {
      if (firstIncomplete === null) {
        firstIncomplete = step.stepKind;
      }
      if (step.status === "failed") {
        failedSteps += 1;
      } else {
        pendingSteps += 1;
      }
    }
  }

  const totalSteps = orderedSteps.length;
  const isCompleted = job.status === "completed";
  const percentComplete =
    totalSteps === 0 ? (isCompleted ? 100 : 0) : Math.round((completedSteps / totalSteps) * 100);

  return {
    job,
    steps: orderedSteps,
    totalSteps,
    completedSteps,
    pendingSteps,
    failedSteps,
    isCompleted,
    isRetryable: job.status === "failed_retryable",
    canResume: !isCompleted,
    currentStep: isCompleted ? null : firstIncomplete,
    percentComplete,
  };
}

export function selectDeletionJobProgressFromState(
  state: BotLifecycleProjectionState,
  jobId: BotDeletionJobId,
): BotDeletionJobProgressView | undefined {
  const job = state.deletionJobs[jobId];
  if (job === undefined) return undefined;
  return selectDeletionJobProgress(job, state.deletionStepsByJobId[jobId] ?? []);
}
