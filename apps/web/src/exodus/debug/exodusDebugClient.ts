/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug client produces developer diagnostic strings intentionally kept out of i18n catalogs */
import {
  getExodusEnvironmentStreams,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  makeCreateNativeForkEnvelope,
  makeCreateSummaryContinuationEnvelope,
  makeSegmentRestartEnvelope,
  makeSegmentSwitchProjectEnvelope,
  selectActiveRoomMembers,
  selectCurrentSegmentBindingForBot,
  selectForksByOrigin,
  selectMainBindingForBot,
  selectMainConversationForBot,
  selectProjectSwitchTargetState,
  selectRoomById,
  selectRoomCoordinator,
  selectRooms,
  selectSegmentBindingsForConversation,
} from "@exodus/client-runtime/conversation";
import {
  makeStartWorkerEnvelope,
  selectCurrentWorkAttempt,
  selectLatestWorkDeliveryForItem,
  selectWorkItemsByOriginConversation,
} from "@exodus/client-runtime/work";
import { selectAllBots, selectBotById } from "@exodus/client-runtime/bot";
import { selectAutomationGrants } from "@exodus/client-runtime/automation";
import { selectDisclosureGrants } from "@exodus/client-runtime/access";
import {
  selectAwaitingApprovalRules,
  selectObservationCursorHealth,
  selectObservationSubscriptions,
  selectSuppressedDeliveryBreakdown,
  type ObservationCursorHealthView,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { EnvironmentThreadShell } from "@exodus/client-runtime/execution";
import {
  RunId,
  RequestId,
  type ProjectId,
  type BindingId,
  type BotId,
  type ConversationId,
  type EntityVersion,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import { HandoffId, type SegmentRestartMode } from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type { EvidenceQueryRequest } from "@exodus/contracts/source";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";
import type {
  DebugCommandReceiptSummary,
  DebugEvidenceCandidate,
  DebugHandoffCandidate,
  DebugRuntimeTelemetry,
  ObservationCoverageLabel,
  ObservationHealthView,
  ObservationSubscriptionRowView,
  TriggerForkInput,
  TriggerWorkerInput,
} from "./exodusDebugTypes";

const exodusStreams = getExodusEnvironmentStreams(connectionAtomRuntime);

export const exodusProjectionSubscriptionAtom = exodusStreams.domainProjection;
export const exodusObservationSubscriptionAtom = exodusStreams.observationProjection;
export const exodusHostResourcesAtom = exodusStreams.hostResources;
export const exodusResourceTelemetryAtom = exodusStreams.resourceTelemetry;
export const exodusDispatchCommand = exodusStreams.dispatchCommand;
export const exodusObservationSnapshotCommand = exodusStreams.observationSnapshot;
export const exodusPersonaCurrentCommand = exodusStreams.personaCurrent;
export const exodusPersonaHistoryCommand = exodusStreams.personaHistory;
export const exodusEvidenceQueryCommand = exodusStreams.evidenceQuery;

export function formatTimestampMs(timestampMs: number | null | undefined): string | null {
  if (timestampMs === null || timestampMs === undefined || timestampMs <= 0) return null;
  const parsed = DateTime.make(timestampMs);
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : null;
}

export function formatDebugFailureCause(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  if (squashed instanceof Error) {
    return errorDisplayMessage(squashed, m) ?? squashed.message;
  }
  if (typeof squashed === "object" && squashed !== null && "_tag" in squashed) {
    return String(squashed._tag);
  }
  return "Environment request failed.";
}

function mapObservationCoverageLabel(cursorHealth: ObservationCursorHealthView): ObservationCoverageLabel {
  if (cursorHealth.coverageMode === "uninitialized") {
    return "uninitialized";
  }
  if (cursorHealth.hasHistoryGap || cursorHealth.coverageMode === "history_gap") {
    return "history_gap";
  }
  if (cursorHealth.coverageMode === "full_catchup") {
    return "complete";
  }
  return "partial";
}

export function buildObservationHealthView(
  state: ObservationProjectionState,
  lastRefreshedAt: string | null,
): ObservationHealthView {
  const subscriptions = selectObservationSubscriptions(state);
  const rows: Array<ObservationSubscriptionRowView> = [];
  let complete = 0;
  let partial = 0;
  let historyGap = 0;
  let uninitialized = 0;
  let latestSyncAt: string | null = lastRefreshedAt;

  for (const subscription of subscriptions) {
    const cursorHealth = selectObservationCursorHealth(state, subscription.subscriptionId);
    const coverageLabel = mapObservationCoverageLabel(cursorHealth);
    if (coverageLabel === "complete") complete += 1;
    else if (coverageLabel === "partial") partial += 1;
    else if (coverageLabel === "history_gap") historyGap += 1;
    else uninitialized += 1;

    if (
      cursorHealth.lastSyncAt !== null &&
      (latestSyncAt === null || cursorHealth.lastSyncAt > latestSyncAt)
    ) {
      latestSyncAt = cursorHealth.lastSyncAt;
    }
    rows.push({ subscription, cursorHealth, coverageLabel });
  }

  return {
    subscriptions: rows,
    coverageCounts: { complete, partial, historyGap, uninitialized },
    suppressed: selectSuppressedDeliveryBreakdown(state),
    awaitingApprovalRuleCount: selectAwaitingApprovalRules(state).length,
    activeAutomationGrantCount: selectAutomationGrants(state).filter(
      (grant) => grant.revokedAt === null,
    ).length,
    activeDisclosureGrantCount: selectDisclosureGrants(state).filter(
      (grant) => grant.revokedAt === null,
    ).length,
    lastRefreshedAt: latestSyncAt,
  };
}

function collectHandoffCandidates(
  projection: DomainProjectionState,
  forks: ReadonlyArray<DebugRuntimeTelemetry["forks"][number]>,
  conversationId: DebugRuntimeTelemetry["mainConversationId"],
  lastReceipt: DebugCommandReceiptSummary | null,
): ReadonlyArray<DebugHandoffCandidate> {
  const seen = new Set<string>();
  const items: Array<DebugHandoffCandidate> = [];
  if (lastReceipt?.handoffId !== null && lastReceipt !== null) {
    seen.add(lastReceipt.handoffId);
    items.push({
      handoffId: lastReceipt.handoffId,
      source: "receipt",
      detail: lastReceipt.command,
    });
  }
  for (const fork of forks) {
    if (fork.handoffId === null || seen.has(fork.handoffId)) continue;
    seen.add(fork.handoffId);
    items.push({
      handoffId: fork.handoffId,
      source: "fork",
      detail: `${fork.title} (${fork.mode})`,
    });
  }
  if (conversationId !== null) {
    for (const anchor of Object.values(projection.chapterAnchors)) {
      if (anchor.conversationId !== conversationId || anchor.deletedAt !== null) continue;
      const handoffId = anchor.metadata.handoffId;
      if (handoffId === undefined || seen.has(handoffId)) continue;
      seen.add(handoffId);
      items.push({
        handoffId,
        source: "chapter_anchor",
        detail: anchor.title,
      });
    }
  }
  return items;
}

function collectEvidenceCandidates(
  workItems: DebugRuntimeTelemetry["workItems"],
  lastReceipt: DebugCommandReceiptSummary | null,
): ReadonlyArray<DebugEvidenceCandidate> {
  const items: Array<DebugEvidenceCandidate> = [];
  if (lastReceipt !== null) {
    items.push(
      {
        kind: "receipt",
        id: lastReceipt.receiptId,
        label: `Receipt (${lastReceipt.command})`,
      },
      {
        kind: "request",
        id: lastReceipt.requestId,
        label: `Request (${lastReceipt.command})`,
      },
    );
  }
  for (const entry of workItems) {
    if (entry.currentAttempt === null) continue;
    items.push({
      kind: "attempt",
      id: entry.currentAttempt.attemptId,
      label: `Attempt #${entry.currentAttempt.attemptOrdinal} (${entry.workItem.status})`,
    });
  }
  return items;
}

export function buildDebugRuntimeTelemetry(input: {
  readonly projection: DomainProjectionState;
  readonly selectedBotId: BotId | null;
  readonly selectedRoomId: RoomId | null;
  readonly selectedProjectId: ProjectId | null;
  readonly scratchProjectIds?: ReadonlySet<ProjectId>;
  readonly threadShells?: ReadonlyArray<
    Pick<EnvironmentThreadShell, "id" | "latestRun" | "runtime">
  >;
  readonly lastReceipt?: DebugCommandReceiptSummary | null;
}): DebugRuntimeTelemetry {
  const { projection, selectedBotId, selectedRoomId, selectedProjectId } = input;
  const isScratch =
    input.scratchProjectIds === undefined
      ? undefined
      : (projectId: ProjectId) => input.scratchProjectIds!.has(projectId);

  const selectedBot =
    selectedBotId === null ? null : (selectBotById(projection, selectedBotId) ?? null);
  const mainConversation =
    selectedBotId === null ? null : selectMainConversationForBot(projection, selectedBotId);
  const mainConversationId = mainConversation?.conversationId ?? null;
  const mainBinding =
    selectedBotId === null ? null : selectMainBindingForBot(projection, selectedBotId, isScratch);
  const currentSegment =
    selectedBotId === null ? null : selectCurrentSegmentBindingForBot(projection, selectedBotId);
  const segments =
    mainConversationId === null
      ? []
      : selectSegmentBindingsForConversation(projection, mainConversationId);
  const projectSwitchState =
    selectedBotId === null
      ? null
      : selectProjectSwitchTargetState(projection, selectedBotId, selectedProjectId);

  const rawWorkItems =
    mainConversationId === null
      ? []
      : selectWorkItemsByOriginConversation(projection, mainConversationId);
  const workItems = rawWorkItems.map((workItem) => ({
    workItem,
    currentAttempt: selectCurrentWorkAttempt(projection, workItem.workItemId),
    latestDelivery: selectLatestWorkDeliveryForItem(projection, workItem.workItemId),
  }));
  const forks =
    mainConversationId === null ? [] : selectForksByOrigin(projection, mainConversationId);

  const threadShell =
    mainBinding === null || input.threadShells === undefined
      ? null
      : (input.threadShells.find((shell) => shell.id === mainBinding.threadId) ?? null);
  const activeThreadRunId =
    threadShell?.runtime?.activeRunId ?? threadShell?.latestRun?.runId ?? null;
  const activeThreadRunStatus =
    threadShell?.runtime?.status ?? threadShell?.latestRun?.status ?? null;
  const latestCompletedRunId =
    threadShell?.latestRun?.status === "completed" ? threadShell.latestRun.runId : null;

  const room =
    selectedRoomId === null ? null : (selectRoomById(projection, selectedRoomId) ?? null);
  const roomDetail =
    room === null
      ? null
      : {
          room,
          coordinator: selectRoomCoordinator(projection, room.roomId),
          activeMembers: selectActiveRoomMembers(projection, room.roomId),
        };

  return {
    selectedBot,
    mainConversationId,
    mainBinding,
    currentSegment,
    pointerVersion: currentSegment?.currentBinding.version ?? mainBinding?.version ?? null,
    segments,
    projectSwitchState,
    workItems,
    forks,
    activeThreadRunId,
    activeThreadRunStatus,
    latestCompletedRunId,
    roomDetail,
    handoffCandidates: collectHandoffCandidates(
      projection,
      forks,
      mainConversationId,
      input.lastReceipt ?? null,
    ),
    evidenceCandidates: collectEvidenceCandidates(workItems, input.lastReceipt ?? null),
  };
}

export function buildStartWorkerDebugEnvelope(input: {
  readonly botId: BotId;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly projectId: ProjectId | null;
  readonly worker: TriggerWorkerInput;
  readonly requestId?: string;
}):
  | { readonly ok: true; readonly envelope: CommandEnvelope }
  | { readonly ok: false; readonly error: string } {
  const goal = input.worker.goal.trim();
  const completionCondition = input.worker.completionCondition.trim();
  const prompt = input.worker.prompt.trim();
  if (!goal || !completionCondition || !prompt) {
    return { ok: false, error: "Goal, completion condition, and prompt must be non-empty." };
  }
  return {
    ok: true,
    envelope: makeStartWorkerEnvelope({
      requestId: RequestId.make(input.requestId ?? randomUUID()),
      origin: {
        conversationId: input.originConversationId,
        bindingId: input.originBindingId,
        messageId: null,
        initiator: { kind: "user" },
        audience: { kind: "bot_private", botId: input.botId },
      },
      responsibleBotId: input.botId,
      projectId: input.projectId,
      goal,
      completionCondition,
      prompt,
      grantProjectAccessOnConfirm: input.worker.grantProjectAccessOnConfirm,
    }),
  };
}

export function buildForkDebugEnvelope(input: {
  readonly originConversationId: ConversationId;
  readonly originBindingId: NonNullable<DebugRuntimeTelemetry["mainBinding"]>["bindingId"];
  readonly targetProjectId: ProjectId | null;
  readonly fork: TriggerForkInput;
  readonly requestId?: string;
}):
  | { readonly ok: true; readonly envelope: CommandEnvelope }
  | { readonly ok: false; readonly error: string } {
  const requestId = RequestId.make(input.requestId ?? randomUUID());
  const trimmedTitle = input.fork.title.trim();
  if (input.fork.mode === "native_fork") {
    const trimmedRunId = input.fork.originCutRunId.trim();
    if (!trimmedRunId) {
      return { ok: false, error: "Native fork requires an originCutRunId." };
    }
    return {
      ok: true,
      envelope: makeCreateNativeForkEnvelope({
        requestId,
        originConversationId: input.originConversationId,
        originBindingId: input.originBindingId,
        originCutRunId: RunId.make(trimmedRunId),
        targetProjectId: input.targetProjectId,
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
      }),
    };
  }
  return {
    ok: true,
    envelope: makeCreateSummaryContinuationEnvelope({
      requestId,
      originConversationId: input.originConversationId,
      originBindingId: input.originBindingId,
      targetProjectId: input.targetProjectId,
      ...(trimmedTitle ? { title: trimmedTitle } : {}),
    }),
  };
}

export function buildSegmentSwitchDebugEnvelope(input: {
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  readonly expectedVersion: EntityVersion | null;
  readonly createNew?: boolean;
  readonly requestId?: string;
}): CommandEnvelope {
  return makeSegmentSwitchProjectEnvelope({
    requestId: RequestId.make(input.requestId ?? randomUUID()),
    botId: input.botId,
    projectId: input.projectId,
    expectedVersion: input.expectedVersion,
    ...(input.createNew === undefined ? {} : { createNew: input.createNew }),
  });
}

export function buildSegmentRestartDebugEnvelope(input: {
  readonly botId: BotId;
  readonly mode: SegmentRestartMode;
  readonly expectedVersion: EntityVersion | null;
  readonly requestId?: string;
}): CommandEnvelope {
  return makeSegmentRestartEnvelope({
    requestId: RequestId.make(input.requestId ?? randomUUID()),
    botId: input.botId,
    mode: input.mode,
    expectedVersion: input.expectedVersion,
  });
}

export function summarizeCommandReceipt(
  receipt: CommandReceipt,
): DebugCommandReceiptSummary {
  const command = receipt.command;
  const rawPayload =
    receipt.outcome.kind === "success" ? receipt.outcome.value : receipt.outcome.error;
  const payloadJson = JSON.stringify(rawPayload, null, 2);
  let handoffId: HandoffId | null = null;
  let summary = `${command} succeeded.`;
  if (
    receipt.outcome.kind === "success" &&
    typeof receipt.outcome.value === "object" &&
    receipt.outcome.value !== null &&
    !Array.isArray(receipt.outcome.value)
  ) {
    const value = receipt.outcome.value;
    if ("handoffId" in value && typeof value.handoffId === "string" && value.handoffId.length > 0) {
      handoffId = HandoffId.make(value.handoffId);
    }
    if ("kind" in value && typeof value.kind === "string") {
      summary = `${command}: ${value.kind}`;
    }
  } else if (receipt.outcome.kind === "error") {
    summary = `${command} failed: ${receipt.outcome.error._tag}`;
  }
  return {
    command,
    requestId: receipt.requestId,
    receiptId: receipt.receiptId,
    outcomeKind: receipt.outcome.kind,
    errorTag: receipt.outcome.kind === "error" ? receipt.outcome.error._tag : null,
    summary,
    createdAt: receipt.createdAt,
    payloadJson,
    handoffId,
  };
}

export function toEvidenceQueryRequest(candidate: DebugEvidenceCandidate): EvidenceQueryRequest {
  switch (candidate.kind) {
    case "request":
      return { kind: "request", requestId: candidate.id };
    case "receipt":
      return { kind: "receipt", receiptId: candidate.id };
    case "attempt":
      return { kind: "attempt", attemptId: candidate.id };
  }
}

export function listBotsAndRooms(projection: DomainProjectionState) {
  return {
    bots: selectAllBots(projection),
    rooms: selectRooms(projection),
  };
}
