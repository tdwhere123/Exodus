/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug client produces developer diagnostic strings intentionally kept out of i18n catalogs */
import {
  createExodusDispatchCommand,
  emptyObservationProjectionState,
  foldObservationProjectionUpdates,
  makeCreateNativeForkEnvelope,
  makeCreateSummaryContinuationEnvelope,
  makeSegmentRestartEnvelope,
  makeSegmentSwitchProjectEnvelope,
  makeStartWorkerEnvelope,
  selectActiveRoomMembers,
  selectAllBots,
  selectBotById,
  selectCurrentSegmentBindingForBot,
  selectCurrentWorkAttempt,
  selectForksByOrigin,
  selectLatestWorkDeliveryForItem,
  selectMainBindingForBot,
  selectMainConversationForBot,
  selectObservationCursorHealth,
  selectObservationSubscriptions,
  selectProjectSwitchTargetState,
  selectRoomById,
  selectRoomCoordinator,
  selectRooms,
  selectSegmentBindingsForConversation,
  selectSuppressedDeliveryBreakdown,
  selectWorkItemsByOriginConversation,
  subscribeDomainProjection,
  type DomainProjectionState,
  type ObservationProjectionState,
} from "@exodus/client-runtime/exodus";
import { errorDisplayMessage } from "@exodus/client-runtime/errors";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "@exodus/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@exodus/client-runtime/state/shell";
import { RunId, type ProjectId } from "@exodus/contracts";
import {
  type BindingId,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_WS_METHODS,
  HandoffId,
  RequestId,
  type BotId,
  type CommandEnvelope,
  type CommandReceipt,
  type ConversationId,
  type EntityVersion,
  type EvidenceQueryRequest,
  type ObservationCoverageMode,
  type RoomId,
  type SegmentRestartMode,
} from "@exodus/contracts/exodus";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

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

export const exodusProjectionSubscriptionAtom = createEnvironmentSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:exodus:projection",
    subscribe: (_input: Record<string, never>) => subscribeDomainProjection(),
  },
);

export const exodusObservationSubscriptionAtom = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:exodus:observation-subscribe",
    tag: EXODUS_OBSERVATION_QUERY_METHODS.subscribe,
    transform: (stream) =>
      stream.pipe(
        Stream.mapAccum(
          () => emptyObservationProjectionState,
          (state, update) => {
            const next = foldObservationProjectionUpdates([update], state);
            return [next, [next]] as const;
          },
        ),
      ),
  },
);

export const exodusDispatchCommand = createExodusDispatchCommand(connectionAtomRuntime);

export const exodusObservationSnapshotCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:exodus:observation-snapshot",
  tag: EXODUS_OBSERVATION_QUERY_METHODS.snapshot,
});

export const exodusPersonaCurrentCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:exodus:persona-current",
  tag: EXODUS_PERSONA_QUERY_METHODS.current,
});

export const exodusPersonaHistoryCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:exodus:persona-history",
  tag: EXODUS_PERSONA_QUERY_METHODS.history,
});

export const exodusEvidenceQueryCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:exodus:evidence-query",
  tag: EXODUS_WS_METHODS.queryEvidence,
});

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

function mapObservationCoverageLabel(
  mode: ObservationCoverageMode | "uninitialized",
): ObservationCoverageLabel {
  switch (mode) {
    case "full_catchup":
      return "complete";
    case "latest_snapshot":
      return "partial";
    case "history_gap":
      return "history_gap";
    case "uninitialized":
      return "uninitialized";
  }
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
    const coverageLabel = mapObservationCoverageLabel(cursorHealth.coverageMode);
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
  command: string,
  receipt: CommandReceipt,
): DebugCommandReceiptSummary {
  const rawPayload =
    receipt.outcome.kind === "success" ? receipt.outcome.value : receipt.outcome.error;
  const payloadJson = JSON.stringify(rawPayload, null, 2);
  let handoffId: HandoffId | null = null;
  let summary = `${command} succeeded.`;
  if (
    receipt.outcome.kind === "success" &&
    typeof receipt.outcome.value === "object" &&
    receipt.outcome.value !== null
  ) {
    const value = receipt.outcome.value as Record<string, unknown>;
    if (typeof value.handoffId === "string" && value.handoffId.length > 0) {
      handoffId = HandoffId.make(value.handoffId);
    }
    if (typeof value.kind === "string") {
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
