import {
  canCancelDelivery,
  canRetryDelivery,
  makeRetryRoomDeliveryEnvelope,
  makeSendRoomMessageEnvelope,
  makeStopRoomMemberRunEnvelope,
  selectActiveRoomMembers,
  selectRoomCoordinator,
  selectRoomTimelineMessages,
} from "@exodus/client-runtime/conversation";
import { threadRequestAction } from "@exodus/client-runtime/execution";
import {
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  extractMentionedBotIds,
  type MessageId,
  type RecipientDelivery,
  type RoomMessage,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ExecutionRun, ExecutionThreadProjection } from "@exodus/contracts/execution";
import type {
  Bot,
  BotId,
  DeliveryId,
  EnvironmentId,
  RoomId,
  RuntimeRequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";

import { currentMemberBinding, selectRoomMessageDeliveries } from "./roomDeliverySource";

export function resolveRoomRecipientsState(
  state: DomainProjectionState,
  roomId: RoomId,
  selectedBotIds: readonly BotId[],
) {
  const members = selectActiveRoomMembers(state, roomId).flatMap(({ botId }) => {
    const bot = state.bots[botId];
    return bot?.lifecycle === "active" ? [bot] : [];
  });
  const activeIds = new Set(members.map(({ botId }) => botId));
  const coordinatorView = selectRoomCoordinator(state, roomId);
  const coordinator = coordinatorView?.isValid ? coordinatorView.bot : null;
  const explicitBotIds = [...new Set(selectedBotIds)];
  const hasExplicitRecipients = explicitBotIds.length > 0;
  const activeExplicitBotIds = explicitBotIds.filter((botId) => activeIds.has(botId));
  const recipientBotIds = hasExplicitRecipients
    ? activeExplicitBotIds
    : coordinator === null
      ? []
      : [coordinator.botId];

  return {
    members,
    coordinator,
    explicitBotIds,
    unavailableBotIds: explicitBotIds.filter((botId) => !activeIds.has(botId)),
    recipientBotIds,
    canSend: recipientBotIds.length > 0,
    canSendWithoutMention: coordinator !== null,
    blockedReason:
      recipientBotIds.length > 0
        ? null
        : hasExplicitRecipients
          ? ("no_active_recipients" as const)
          : ("no_active_coordinator" as const),
  };
}

export function buildRoomSendEnvelope({
  state,
  selectedBotIds = [],
  ...send
}: Parameters<typeof makeSendRoomMessageEnvelope>[0] & {
  readonly state: DomainProjectionState;
  readonly selectedBotIds?: readonly BotId[];
}) {
  const mentions = send.mentions ?? [];
  const selected = [...extractMentionedBotIds(mentions), ...selectedBotIds];
  const routing = resolveRoomRecipientsState(state, send.roomId, selected);
  if (!routing.canSend) return null;

  const unmentionedIds = new Set(routing.explicitBotIds.length > 0 ? routing.recipientBotIds : []);
  const routedMentions = mentions.filter(
    (mention) => mention.kind === "resource" || unmentionedIds.delete(mention.botId),
  );
  for (const botId of unmentionedIds) routedMentions.push({ kind: "bot", botId });

  return makeSendRoomMessageEnvelope({ ...send, mentions: routedMentions });
}

type ReportedTurn = Pick<
  ExecutionThreadProjection["providerTurns"][number],
  "id" | "turnTokenUsage"
>;

export type RoomDeliveryRun = Pick<
  ExecutionRun,
  "id" | "threadId" | "status" | "activeAttemptId"
> & {
  readonly userMessageId?: ExecutionRun["userMessageId"];
  readonly activity?: "using_tool" | "replying" | undefined;
  readonly approvalRequestIds?: readonly RuntimeRequestId[] | undefined;
  readonly steerDeliveryStatus?: "accepted" | "completed" | "stopped";
  readonly turnUsage?: readonly ReportedTurn[] | undefined;
};

type RoomDeliveryTurnItem = Pick<
  ExecutionThreadProjection["turnItems"][number],
  "type" | "threadId" | "runId" | "status"
> & {
  readonly messageId?: string | undefined;
  readonly inputIntent?: string | undefined;
};

type RoomRunProgressInput = {
  readonly attempts?: readonly Pick<
    ExecutionThreadProjection["attempts"][number],
    "id" | "runId"
  >[];
  readonly runs: readonly RoomDeliveryRun[];
  readonly turnItems?: readonly RoomDeliveryTurnItem[];
  readonly nodes: readonly Pick<
    ExecutionThreadProjection["nodes"][number],
    "id" | "kind" | "runId" | "runtimeRequestId" | "providerTurnId" | "threadId" | "status"
  >[];
  readonly providerTurns: readonly Pick<
    ExecutionThreadProjection["providerTurns"][number],
    "id" | "runAttemptId" | "status" | "ordinal" | "turnTokenUsage"
  >[];
  readonly runtimeRequests: readonly Pick<
    ExecutionThreadProjection["runtimeRequests"][number],
    "id" | "status" | "kind" | "responseCapability" | "nodeId" | "providerTurnId"
  >[];
};

/** These display phases summarize confirmed events; none changes runtime state. */
export function projectRoomDeliveryRuns(
  projection: RoomRunProgressInput,
  inspectUsage = false,
): readonly RoomDeliveryRun[] {
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const nodes = new Map(projection.nodes.map((node) => [node.id, node]));
  const turns = new Map(projection.providerTurns.map((turn) => [turn.id, turn]));
  const waiting = new Map<ExecutionRun["id"], RuntimeRequestId[]>();
  for (const request of projection.runtimeRequests) {
    if (threadRequestAction(request) !== "approval" || request.providerTurnId === null) continue;
    const node = nodes.get(request.nodeId);
    const turn = turns.get(request.providerTurnId);
    if (
      node?.kind !== "approval_request" ||
      node.runId === null ||
      node.runtimeRequestId !== request.id ||
      node.providerTurnId !== request.providerTurnId ||
      turn?.runAttemptId == null
    )
      continue;
    const run = runs.get(node.runId);
    if (
      run?.threadId === node.threadId &&
      run.activeAttemptId === turn.runAttemptId &&
      (run.status === "running" || run.status === "waiting")
    ) {
      const requests = waiting.get(run.id) ?? [];
      requests.push(request.id);
      waiting.set(run.id, requests);
    }
  }
  // A thread may retain older provider turns even within the same run attempt.
  // Only inspect structural lifecycle fields, never model thoughts, tool names or payloads.
  const latestTurns = new Map<
    NonNullable<RoomDeliveryRun["activeAttemptId"]>,
    RoomRunProgressInput["providerTurns"][number]
  >();
  for (const turn of projection.providerTurns) {
    if (turn.runAttemptId === null) continue;
    const previous = latestTurns.get(turn.runAttemptId);
    if (previous === undefined || previous.ordinal < turn.ordinal)
      latestTurns.set(turn.runAttemptId, turn);
  }
  const activity = new Map<RoomDeliveryRun["id"], NonNullable<RoomDeliveryRun["activity"]>>();
  for (const node of projection.nodes) {
    if (
      node.status !== "running" ||
      (node.kind !== "tool_call" && node.kind !== "assistant_message") ||
      node.runId === null
    )
      continue;
    const run = runs.get(node.runId);
    if (run?.status !== "running" || run.threadId !== node.threadId || run.activeAttemptId === null)
      continue;
    const latest = latestTurns.get(run.activeAttemptId);
    if (latest?.status !== "running" || latest.id !== node.providerTurnId) continue;
    if (node.kind === "tool_call") activity.set(run.id, "using_tool");
    else if (!activity.has(run.id)) activity.set(run.id, "replying");
  }
  const promotedItems = new Map<string, RoomDeliveryTurnItem | null>();
  for (const item of projection.turnItems ?? []) {
    if (
      item.type !== "user_message" ||
      item.inputIntent !== "promoted_queued_to_steer" ||
      item.messageId === undefined
    )
      continue;
    // The queued run is cancelled by design; the exact input may live on a different run.
    const key = JSON.stringify([item.threadId, item.messageId]);
    promotedItems.set(key, promotedItems.has(key) ? null : item);
  }
  // Keep each reported turn separate. A partial set of counters is not a run total.
  const usage = new Map<ExecutionRun["id"], ReportedTurn[]>();
  if (inspectUsage) {
    const owners = new Map(projection.attempts?.map((a) => [a.id, a.runId]));
    for (const turn of projection.providerTurns) {
      const owner = turn.runAttemptId && owners.get(turn.runAttemptId);
      if (!owner) continue;
      const turns = usage.get(owner) ?? [];
      turns.push({ id: turn.id, turnTokenUsage: turn.turnTokenUsage });
      usage.set(owner, turns);
    }
  }
  return projection.runs.map((source) => {
    const run = usage.has(source.id) ? { ...source, turnUsage: usage.get(source.id) } : source;
    const approvalRequestIds = waiting.get(run.id);
    if (approvalRequestIds) return { ...run, approvalRequestIds };
    const current = activity.get(run.id);
    if (current) return { ...run, activity: current };
    if (run.status !== "cancelled" || run.userMessageId === undefined) return run;
    const item = promotedItems.get(JSON.stringify([run.threadId, run.userMessageId]));
    if (
      item?.runId == null ||
      item.runId === run.id ||
      runs.get(item.runId)?.threadId !== run.threadId
    )
      return run;
    const steerDeliveryStatus =
      item.status === "completed"
        ? "completed"
        : item.status === "pending" || item.status === "running"
          ? "accepted"
          : item.status === "interrupted"
            ? "stopped"
            : undefined;
    return steerDeliveryStatus === undefined ? run : { ...run, steerDeliveryStatus };
  });
}

export interface RoomMemberDelivery {
  readonly delivery: RecipientDelivery;
  readonly botId: BotId | undefined;
  readonly bot: Bot | undefined;
  readonly run: RoomDeliveryRun | undefined;
  readonly canRetry: boolean;
  readonly canStop: boolean;
  readonly canCancel: boolean;
}

// A newer server fact retires feedback from commands scoped to the previous fact.
export function roomDeliveryActionKey(
  environmentId: EnvironmentId,
  action: "retry" | "stop" | "cancel",
  { delivery, run }: RoomMemberDelivery,
) {
  return JSON.stringify([
    environmentId,
    action,
    delivery.deliveryId,
    delivery.version ?? delivery.updatedAt,
    delivery.commandId,
    run?.id,
    run?.activeAttemptId,
  ]);
}

function nativeRunStatus(
  run: RoomDeliveryRun | undefined,
): "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted" | undefined {
  switch (run?.status) {
    case "queued":
    case "running":
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return run.status;
    default:
      return undefined;
  }
}

function canStopRun(run: RoomDeliveryRun | undefined) {
  return (
    run !== undefined &&
    run.activeAttemptId !== null &&
    (run.status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting")
  );
}

export function projectRoomMessageDeliveries(
  state: DomainProjectionState,
  roomId: RoomId,
  messageId: MessageId,
  runsByThread?: ReadonlyMap<ThreadId, readonly RoomDeliveryRun[]>,
): readonly RoomMemberDelivery[] {
  return selectRoomMessageDeliveries(state, roomId, messageId).map((delivery) => {
    const binding = state.bindings[delivery.bindingId];
    const botId = delivery.recipientBotId ?? binding?.botId;
    const acceptance = delivery.status === "native_accepted" ? delivery.nativeAcceptance : null;
    const run =
      acceptance?.runId == null
        ? undefined
        : runsByThread
            ?.get(acceptance.threadId)
            ?.find((run) => run.id === acceptance.runId && run.threadId === acceptance.threadId);
    const isRoomMemberBinding =
      binding !== undefined &&
      binding.kind === "room_member" &&
      binding.botId === botId &&
      binding.generation === delivery.frozenInput.bindingGeneration &&
      binding.conversationId === state.rooms[roomId]?.conversationId &&
      binding.threadId === acceptance?.threadId;

    const canShowLiveDetail =
      isRoomMemberBinding &&
      currentMemberBinding(state, roomId, binding.botId)?.bindingId === binding.bindingId;
    const status = nativeRunStatus(run);
    return {
      delivery,
      botId,
      bot: botId === undefined ? undefined : state.bots[botId],
      run:
        !canShowLiveDetail && (run?.approvalRequestIds || run?.activity || run?.turnUsage)
          ? { ...run, approvalRequestIds: undefined, activity: undefined, turnUsage: undefined }
          : run,
      canRetry: botId !== undefined && canRetryDelivery(delivery, state),
      canStop: isRoomMemberBinding && canStopRun(run),
      canCancel: canCancelDelivery(
        delivery,
        status === undefined ? {} : { nativeRunStatus: status },
      ),
    };
  });
}

export function buildRetryFailedRecipientsEnvelope(input: {
  readonly state: DomainProjectionState;
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly deliveryIds: readonly DeliveryId[];
  readonly createRequestId: () => string;
}) {
  const selected = new Set(input.deliveryIds);
  return projectRoomMessageDeliveries(input.state, input.roomId, input.messageId).flatMap(
    ({ delivery, canRetry }) =>
      canRetry && selected.has(delivery.deliveryId)
        ? [
            makeRetryRoomDeliveryEnvelope({
              requestId: input.createRequestId(),
              roomId: input.roomId,
              deliveryId: delivery.deliveryId,
              expectedVersion: delivery.version ?? null,
            }),
          ]
        : [],
  );
}

export function buildStopRoomMemberEnvelope(input: {
  readonly state: DomainProjectionState;
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly deliveryId: DeliveryId;
  readonly runsByThread: ReadonlyMap<ThreadId, readonly RoomDeliveryRun[]>;
  readonly createRequestId: () => string;
}) {
  const target = projectRoomMessageDeliveries(
    input.state,
    input.roomId,
    input.messageId,
    input.runsByThread,
  ).find(({ delivery }) => delivery.deliveryId === input.deliveryId);
  if (!target?.canStop || target.botId === undefined || target.run?.activeAttemptId == null) {
    return null;
  }

  return makeStopRoomMemberRunEnvelope({
    requestId: input.createRequestId(),
    roomId: input.roomId,
    botId: target.botId,
    runId: target.run.id,
    runAttemptVersion: target.run.activeAttemptId,
  });
}

function resolveRoomReplyStatus(
  state: DomainProjectionState,
  message: RoomMessage,
): RoomMessage["publicationStatus"] {
  if (message.publicationStatus === "publishing" && message.author.kind === "bot") {
    const member = state.roomMembers[roomMemberKey(message.roomId, message.author.botId)];
    if (member?.status === "removed") return "interrupted";
  }
  return message.publicationStatus;
}

export function projectRoomTimelineMessages(state: DomainProjectionState, roomId: RoomId) {
  return selectRoomTimelineMessages(state, roomId).map((message) => {
    const publicationStatus = resolveRoomReplyStatus(state, message);
    return publicationStatus === message.publicationStatus
      ? message
      : { ...message, publicationStatus };
  });
}

export type RoomDeliveryAttemptAction = "retry" | "stop" | "cancel";

export interface RoomDeliveryAttempt {
  readonly action: RoomDeliveryAttemptAction;
  readonly deliveryId: DeliveryId;
  readonly requestId: string;
  readonly envelope: CommandEnvelope;
}

const attemptMemory = new Map<string, string>();

function roomDeliveryAttemptKey(
  environmentId: EnvironmentId,
  action: RoomDeliveryAttemptAction,
  deliveryId: DeliveryId,
) {
  return `${environmentId}.${deliveryId}.${action}`;
}

function readAttemptRaw(key: string): string | null {
  const memory = attemptMemory.get(key);
  if (memory !== undefined) return memory;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeAttemptRaw(key: string, value: string) {
  attemptMemory.set(key, value);
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // The in-memory copy still reconciles this session when storage is unavailable.
  }
}

function deleteAttemptRaw(key: string) {
  attemptMemory.delete(key);
  try {
    sessionStorage.removeItem(key);
  } catch {
    // The in-memory copy is already gone.
  }
}

export function readRoomDeliveryAttempt(
  environmentId: EnvironmentId,
  action: RoomDeliveryAttemptAction,
  deliveryId: DeliveryId,
): RoomDeliveryAttempt | null {
  const raw = readAttemptRaw(roomDeliveryAttemptKey(environmentId, action, deliveryId));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as RoomDeliveryAttempt;
    if (parsed.action !== action || parsed.deliveryId !== deliveryId) return null;
    if (typeof parsed.requestId !== "string" || parsed.envelope?.requestId !== parsed.requestId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function rememberRoomDeliveryAttempt(
  environmentId: EnvironmentId,
  attempt: RoomDeliveryAttempt,
) {
  writeAttemptRaw(
    roomDeliveryAttemptKey(environmentId, attempt.action, attempt.deliveryId),
    JSON.stringify(attempt),
  );
}

export function clearRoomDeliveryAttempt(
  environmentId: EnvironmentId,
  action: RoomDeliveryAttemptAction,
  deliveryId: DeliveryId,
) {
  deleteAttemptRaw(roomDeliveryAttemptKey(environmentId, action, deliveryId));
}

export function unresolvedRoomDeliveryAttempt(
  environmentId: EnvironmentId,
  deliveryId: DeliveryId,
): RoomDeliveryAttempt | null {
  for (const action of ["stop", "cancel", "retry"] as const) {
    const attempt = readRoomDeliveryAttempt(environmentId, action, deliveryId);
    if (attempt !== null) return attempt;
  }
  return null;
}

/** A disabled control is not a receipt. Only this operation's command result concludes it. */
export function roomDeliveryAttemptSettled(conclusion: "accepted" | "error" | "unknown" | null) {
  return conclusion === "accepted" || conclusion === "error";
}
