import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import { hasLeadingProviderCommand, isCompactionCommandMessage } from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Pi's Exodus MCP extension registers host tools under this exact prefix and
// stores them on `dynamic_tool` items with strong `nativeItemRef` identity.
const PI_EXODUS_MCP_PREFIX = "mcp__exodus__";
const CONTINUE_CONTEXT_TOOL_NAME = `${PI_EXODUS_MCP_PREFIX}exodus_continue_context`;
const ALLOWED_HISTORY_READ_TOOLS = new Set<string>(
  BotHistoryToolNames.map((name) => `${PI_EXODUS_MCP_PREFIX}${name}`),
);
const ORDINARY_USER_SOURCES = new Set(["web", "mobile"]);
const ORDINARY_USER_INTENTS = new Set(["turn_start", "queued_turn"]);

type TransferPhase = "request" | "settled";

interface RunRow {
  readonly runId: string;
  readonly threadId: string;
  readonly status: string;
  readonly completedAt: string | null;
  readonly payloadJson: string;
  readonly bindingKind: string;
  readonly botId: string;
  readonly conversationId: string | null;
  readonly conversationKind: string | null;
  readonly threadPayloadJson: string | null;
  readonly threadDeletedAt: string | null;
  readonly threadArchivedAt: string | null;
}

interface MessageRow {
  readonly messageId: string;
  readonly threadId: string;
  readonly role: string;
  readonly streaming: number;
  readonly payloadJson: string;
}

interface TimelineItemRow {
  readonly turnItemId: string;
  readonly threadId: string;
  readonly nodeId: string | null;
  readonly providerTurnId: string | null;
  readonly parentItemId: string | null;
  readonly ordinal: number;
  readonly type: string;
  readonly status: string;
  readonly payloadJson: string;
}

interface ExecutionNodeRow {
  readonly nodeId: string;
  readonly threadId: string;
  readonly kind: string;
  readonly status: string;
  readonly payloadJson: string;
}

interface RunAttemptRow {
  readonly attemptId: string;
  readonly threadId: string;
  readonly status: string;
}

interface RuntimeTurnRow {
  readonly providerTurnId: string;
  readonly threadId: string;
  readonly status: string;
  readonly payloadJson: string;
}

interface ValidatedToolItem {
  readonly isContinue: boolean;
  readonly ordinal: number;
  readonly status: string;
  readonly nativeId: string;
  readonly providerTurnId: string | null;
  readonly startedAtMs: number;
  readonly completedAtMs: number | null;
}

interface ValidatedTimeline {
  readonly continueProviderTurnId: string | null;
  readonly toolCount: number;
  readonly toolItemsByNodeId: ReadonlyMap<string, ValidatedToolItem>;
  readonly assistantNodeIds: ReadonlySet<string>;
  readonly reasoningNodeIds: ReadonlySet<string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJsonObject = (raw: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined;

const parseTimestampMs = (value: unknown): number | undefined => {
  const raw = nonEmptyString(value);
  if (raw === undefined) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
};

const readStrongPiNativeId = (value: unknown): string | undefined =>
  isRecord(value) && value["driver"] === "pi" && value["strength"] === "strong"
    ? nonEmptyString(value["nativeId"])
    : undefined;

const isOrdinaryUserContent = (text: unknown, attachments: unknown): boolean =>
  typeof text === "string" &&
  Array.isArray(attachments) &&
  (text.trim().length > 0 || attachments.length > 0) &&
  !isCompactionCommandMessage({ role: "user", text, attachments }) &&
  !hasLeadingProviderCommand(text);

const validateRunRecord = (
  run: RunRow,
  phase: TransferPhase,
): { readonly userMessageId: string; readonly activeAttemptId: string | null } | undefined => {
  if (run.bindingKind !== "bot_main" || run.conversationKind !== "main" || !run.conversationId) {
    return undefined;
  }
  if (phase === "request") {
    if (run.status !== "running" || run.completedAt !== null) return undefined;
  } else if (run.status !== "completed" || parseTimestampMs(run.completedAt) === undefined) {
    return undefined;
  }
  if (run.threadPayloadJson !== null) {
    if (run.threadDeletedAt !== null || run.threadArchivedAt !== null) return undefined;
    const thread = parseJsonObject(run.threadPayloadJson);
    if (thread === undefined) return undefined;
    const queuePause = thread["queuePause"];
    const lineage = thread["lineage"];
    if (
      (isRecord(queuePause) && queuePause["hold"] != null) ||
      (isRecord(lineage) &&
        (lineage["relationshipToParent"] != null ||
          lineage["sideChat"] === true ||
          lineage["workflowStep"] === true)) ||
      thread["delegatedFrom"] != null ||
      thread["workflowRun"] != null
    ) {
      return undefined;
    }
  }
  const payload = parseJsonObject(run.payloadJson);
  if (
    payload === undefined ||
    (payload["id"] !== undefined && payload["id"] !== run.runId) ||
    (payload["threadId"] !== undefined && payload["threadId"] !== run.threadId) ||
    (payload["status"] !== undefined && payload["status"] !== run.status)
  ) {
    return undefined;
  }
  if (phase === "request") {
    if (payload["completedAt"] != null) return undefined;
  } else if (
    payload["completedAt"] !== undefined &&
    parseTimestampMs(payload["completedAt"]) === undefined
  ) {
    return undefined;
  }
  const userMessageId = nonEmptyString(payload["userMessageId"]);
  const cancelledBackground = payload["restartCancelledBackgroundWork"];
  const rawAttemptId = payload["activeAttemptId"];
  if (
    userMessageId === undefined ||
    payload["restartContinuationOfRunId"] != null ||
    payload["manualContinuationOfRunId"] != null ||
    payload["usageLimitContinuationOfRunId"] != null ||
    payload["delegatedTaskId"] != null ||
    payload["delegatedCompletion"] != null ||
    payload["outputSchema"] != null ||
    payload["output"] != null ||
    payload["steerWhenReadyRunId"] != null ||
    payload["contextHandoffId"] != null ||
    payload["queueHeld"] === true ||
    (Array.isArray(cancelledBackground) && cancelledBackground.length > 0) ||
    (rawAttemptId != null && nonEmptyString(rawAttemptId) === undefined)
  ) {
    return undefined;
  }
  return { userMessageId, activeAttemptId: typeof rawAttemptId === "string" ? rawAttemptId : null };
};

const validateMessages = (
  rows: ReadonlyArray<MessageRow>,
  threadId: string,
  userMessageId: string,
): ReadonlySet<string> | undefined => {
  let sawInitiatingUserMessage = false;
  const emptyAssistantMessageIds = new Set<string>();
  for (const row of rows) {
    if (row.threadId !== threadId || row.streaming !== 0) return undefined;
    const payload = parseJsonObject(row.payloadJson);
    if (
      payload === undefined ||
      payload["id"] !== row.messageId ||
      payload["role"] !== row.role ||
      payload["streaming"] !== false
    ) {
      return undefined;
    }
    if (row.role === "user") {
      if (
        sawInitiatingUserMessage ||
        row.messageId !== userMessageId ||
        payload["createdBy"] !== "user" ||
        typeof payload["creationSource"] !== "string" ||
        !ORDINARY_USER_SOURCES.has(payload["creationSource"]) ||
        payload["senderThreadId"] != null ||
        payload["linkedSender"] != null ||
        payload["idleCompaction"] != null ||
        payload["workflowScript"] === true ||
        payload["delegatedCompletion"] != null ||
        payload["notification"] != null ||
        payload["workerQuestionOverride"] != null ||
        !isOrdinaryUserContent(payload["text"], payload["attachments"])
      ) {
        return undefined;
      }
      sawInitiatingUserMessage = true;
    } else if (row.role === "assistant") {
      if (
        typeof payload["text"] !== "string" ||
        payload["text"].trim().length > 0 ||
        !Array.isArray(payload["attachments"]) ||
        payload["attachments"].length > 0
      ) {
        return undefined;
      }
      emptyAssistantMessageIds.add(row.messageId);
    } else {
      return undefined;
    }
  }
  return sawInitiatingUserMessage ? emptyAssistantMessageIds : undefined;
};

const validateDynamicToolItem = (
  row: TimelineItemRow,
  payload: Record<string, unknown>,
  input: {
    readonly toolCallId: string;
    readonly phase: TransferPhase;
    readonly hasContinueItem: boolean;
    readonly seenToolCallIds: Set<string>;
  },
): ValidatedToolItem | undefined => {
  const nativeId = readStrongPiNativeId(payload["nativeItemRef"]);
  const toolName = nonEmptyString(payload["toolName"]);
  const startedAtMs = parseTimestampMs(payload["startedAt"]);
  if (
    nativeId === undefined ||
    toolName === undefined ||
    startedAtMs === undefined ||
    input.seenToolCallIds.has(nativeId)
  ) {
    return undefined;
  }
  input.seenToolCallIds.add(nativeId);

  if (toolName === CONTINUE_CONTEXT_TOOL_NAME) {
    if (input.hasContinueItem || nativeId !== input.toolCallId) return undefined;
    if (input.phase === "request") {
      if (row.status !== "running" || payload["completedAt"] != null) return undefined;
      return {
        isContinue: true,
        ordinal: row.ordinal,
        status: row.status,
        nativeId,
        providerTurnId: row.providerTurnId,
        startedAtMs,
        completedAtMs: null,
      };
    }
    const completedAtMs = parseTimestampMs(payload["completedAt"]);
    if (row.status !== "completed" || completedAtMs === undefined || startedAtMs > completedAtMs) {
      return undefined;
    }
    return {
      isContinue: true,
      ordinal: row.ordinal,
      status: row.status,
      nativeId,
      providerTurnId: row.providerTurnId,
      startedAtMs,
      completedAtMs,
    };
  }

  if (!ALLOWED_HISTORY_READ_TOOLS.has(toolName) || nativeId === input.toolCallId) return undefined;
  const completedAtMs = parseTimestampMs(payload["completedAt"]);
  if (row.status !== "completed" || completedAtMs === undefined || startedAtMs > completedAtMs) {
    return undefined;
  }
  return {
    isContinue: false,
    ordinal: row.ordinal,
    status: row.status,
    nativeId,
    providerTurnId: row.providerTurnId,
    startedAtMs,
    completedAtMs,
  };
};

const validateTimelineOrder = (input: {
  readonly userOrdinal: number | undefined;
  readonly continueItem: ValidatedToolItem | undefined;
  readonly phase: TransferPhase;
  readonly emptyAssistantMessageIds: ReadonlySet<string>;
  readonly matchedAssistantMessageIds: ReadonlySet<string>;
  readonly nonCheckpointOrdinals: ReadonlyArray<number>;
  readonly checkpointOrdinals: ReadonlyArray<number>;
  readonly toolCalls: ReadonlyArray<ValidatedToolItem>;
}): boolean => {
  const { userOrdinal, continueItem } = input;
  if (userOrdinal === undefined) return false;
  if (input.phase === "settled" && continueItem === undefined) return false;
  for (const messageId of input.emptyAssistantMessageIds) {
    if (!input.matchedAssistantMessageIds.has(messageId)) return false;
  }
  for (const ordinal of input.nonCheckpointOrdinals) {
    if (ordinal < userOrdinal) return false;
    if (continueItem !== undefined && ordinal > continueItem.ordinal) return false;
  }
  for (const ordinal of input.checkpointOrdinals) {
    if (ordinal <= userOrdinal) return false;
    if (continueItem !== undefined && ordinal <= continueItem.ordinal) return false;
  }
  // Enforce strictly sequential, non-overlapping tool execution across the run.
  for (let index = 1; index < input.toolCalls.length; index++) {
    const previous = input.toolCalls[index - 1];
    const current = input.toolCalls[index];
    if (
      previous === undefined ||
      current === undefined ||
      previous.isContinue ||
      previous.completedAtMs === null ||
      previous.completedAtMs > current.startedAtMs
    ) {
      return false;
    }
  }
  return true;
};

const hasValidTimelineEnvelope = (
  row: TimelineItemRow,
  payload: Record<string, unknown> | undefined,
  threadId: string,
  runId: RunId,
  seenOrdinals: ReadonlySet<number>,
): payload is Record<string, unknown> =>
  row.threadId === threadId &&
  row.parentItemId === null &&
  Number.isInteger(row.ordinal) &&
  row.ordinal >= 0 &&
  !seenOrdinals.has(row.ordinal) &&
  payload !== undefined &&
  payload["id"] === row.turnItemId &&
  payload["threadId"] === threadId &&
  payload["runId"] === runId &&
  payload["type"] === row.type &&
  payload["status"] === row.status &&
  payload["ordinal"] === row.ordinal &&
  payload["parentItemId"] == null;

const isValidOrdinaryUserItem = (
  row: TimelineItemRow,
  payload: Record<string, unknown>,
  userMessageId: string,
): boolean =>
  payload["messageId"] === userMessageId &&
  row.status === "completed" &&
  typeof payload["inputIntent"] === "string" &&
  ORDINARY_USER_INTENTS.has(payload["inputIntent"]) &&
  payload["steerReceipt"] == null &&
  payload["createdBy"] === "user" &&
  typeof payload["creationSource"] === "string" &&
  ORDINARY_USER_SOURCES.has(payload["creationSource"]) &&
  payload["senderThreadId"] == null &&
  payload["linkedSender"] == null &&
  payload["idleCompaction"] == null &&
  payload["workflowScript"] !== true &&
  isOrdinaryUserContent(payload["text"], payload["attachments"]);

// Git-backed turns append a zero-diff checkpoint item on settlement even when no files changed.
const isValidZeroDiffCheckpointItem = (
  row: TimelineItemRow,
  payload: Record<string, unknown>,
  phase: TransferPhase,
): boolean => {
  const files = payload["files"];
  const filesTotal = payload["filesTotal"];
  return (
    phase === "settled" &&
    row.status === "completed" &&
    Array.isArray(files) &&
    files.length === 0 &&
    payload["filesOmitted"] !== true &&
    (!isRecord(filesTotal) || filesTotal["files"] === 0)
  );
};

const validateTimelineItems = (
  rows: ReadonlyArray<TimelineItemRow>,
  input: {
    readonly threadId: string;
    readonly runId: RunId;
    readonly userMessageId: string;
    readonly toolCallId: string;
    readonly phase: TransferPhase;
    readonly emptyAssistantMessageIds: ReadonlySet<string>;
  },
): ValidatedTimeline | undefined => {
  const seenOrdinals = new Set<number>();
  const seenToolCallIds = new Set<string>();
  const matchedAssistantMessageIds = new Set<string>();
  const toolCalls: Array<ValidatedToolItem> = [];
  const nonCheckpointOrdinals: Array<number> = [];
  const checkpointOrdinals: Array<number> = [];
  const toolItemsByNodeId = new Map<string, ValidatedToolItem>();
  const assistantNodeIds = new Set<string>();
  const reasoningNodeIds = new Set<string>();
  let userOrdinal: number | undefined;
  let continueItem: ValidatedToolItem | undefined;
  let sharedToolProviderTurnId: string | null = null;

  for (const row of rows) {
    const payload = parseJsonObject(row.payloadJson);
    if (!hasValidTimelineEnvelope(row, payload, input.threadId, input.runId, seenOrdinals)) {
      return undefined;
    }
    seenOrdinals.add(row.ordinal);
    if (row.type === "user_message") {
      if (
        userOrdinal !== undefined ||
        !isValidOrdinaryUserItem(row, payload, input.userMessageId)
      ) {
        return undefined;
      }
      userOrdinal = row.ordinal;
      nonCheckpointOrdinals.push(row.ordinal);
    } else if (row.type === "reasoning") {
      if (row.status !== "completed" || payload["streaming"] !== false) return undefined;
      if (row.nodeId !== null) reasoningNodeIds.add(row.nodeId);
      nonCheckpointOrdinals.push(row.ordinal);
    } else if (row.type === "assistant_message") {
      const messageId = nonEmptyString(payload["messageId"]);
      const attachments = payload["attachments"];
      if (
        messageId === undefined ||
        row.status !== "completed" ||
        payload["streaming"] !== false ||
        typeof payload["text"] !== "string" ||
        payload["text"].trim().length > 0 ||
        (attachments != null && (!Array.isArray(attachments) || attachments.length > 0))
      ) {
        return undefined;
      }
      matchedAssistantMessageIds.add(messageId);
      if (row.nodeId !== null) assistantNodeIds.add(row.nodeId);
      nonCheckpointOrdinals.push(row.ordinal);
    } else if (row.type === "dynamic_tool") {
      if (row.providerTurnId !== null) {
        if (sharedToolProviderTurnId === null) sharedToolProviderTurnId = row.providerTurnId;
        else if (sharedToolProviderTurnId !== row.providerTurnId) return undefined;
      }
      const toolItem = validateDynamicToolItem(row, payload, {
        toolCallId: input.toolCallId,
        phase: input.phase,
        hasContinueItem: continueItem !== undefined,
        seenToolCallIds,
      });
      if (toolItem === undefined) return undefined;
      if (toolItem.isContinue) continueItem = toolItem;
      toolCalls.push(toolItem);
      nonCheckpointOrdinals.push(row.ordinal);
      if (row.nodeId !== null) {
        if (toolItemsByNodeId.has(row.nodeId)) return undefined;
        toolItemsByNodeId.set(row.nodeId, toolItem);
      }
    } else if (row.type === "checkpoint") {
      if (!isValidZeroDiffCheckpointItem(row, payload, input.phase)) return undefined;
      checkpointOrdinals.push(row.ordinal);
    } else {
      return undefined;
    }
  }

  if (
    !validateTimelineOrder({
      userOrdinal,
      continueItem,
      phase: input.phase,
      emptyAssistantMessageIds: input.emptyAssistantMessageIds,
      matchedAssistantMessageIds,
      nonCheckpointOrdinals,
      checkpointOrdinals,
      toolCalls,
    })
  ) {
    return undefined;
  }
  return {
    continueProviderTurnId: continueItem?.providerTurnId ?? null,
    toolCount: toolCalls.length,
    toolItemsByNodeId,
    assistantNodeIds,
    reasoningNodeIds,
  };
};

const validateExecutionNodes = (
  rows: ReadonlyArray<ExecutionNodeRow>,
  threadId: string,
  phase: TransferPhase,
  timeline: ValidatedTimeline,
): boolean => {
  if (rows.length === 0) return true;
  const matchedToolNodeIds = new Set<string>();
  for (const row of rows) {
    if (row.threadId !== threadId) return false;
    const payload = parseJsonObject(row.payloadJson);
    if (payload === undefined) return false;
    switch (row.kind) {
      case "root_turn":
        if (row.status !== (phase === "request" ? "running" : "completed")) return false;
        break;
      case "tool_call": {
        const item = timeline.toolItemsByNodeId.get(row.nodeId);
        if (
          item === undefined ||
          row.status !== item.status ||
          readStrongPiNativeId(payload["nativeItemRef"]) !== item.nativeId
        ) {
          return false;
        }
        matchedToolNodeIds.add(row.nodeId);
        break;
      }
      case "assistant_message":
        if (row.status !== "completed" || !timeline.assistantNodeIds.has(row.nodeId)) return false;
        break;
      case "reasoning":
        if (row.status !== "completed" || !timeline.reasoningNodeIds.has(row.nodeId)) return false;
        break;
      default:
        return false;
    }
  }
  return matchedToolNodeIds.size === timeline.toolCount;
};

const validateAttemptsAndTurns = (
  attempts: ReadonlyArray<RunAttemptRow>,
  turns: ReadonlyArray<RuntimeTurnRow>,
  input: {
    readonly threadId: string;
    readonly activeAttemptId: string | null;
    readonly phase: TransferPhase;
    readonly continueProviderTurnId: string | null;
  },
): boolean => {
  const expectedStatus = input.phase === "request" ? "running" : "completed";
  if (attempts.length > 0) {
    const attempt = attempts[0];
    if (
      attempts.length !== 1 ||
      attempt === undefined ||
      attempt.threadId !== input.threadId ||
      attempt.status !== expectedStatus ||
      (input.activeAttemptId !== null && attempt.attemptId !== input.activeAttemptId)
    ) {
      return false;
    }
  }
  if (turns.length > 0) {
    let sawContinueTurn = input.continueProviderTurnId === null;
    for (const turn of turns) {
      const payload = parseJsonObject(turn.payloadJson);
      if (
        turn.threadId !== input.threadId ||
        turn.status !== expectedStatus ||
        payload === undefined ||
        payload["promptDropped"] === true
      ) {
        return false;
      }
      if (turn.providerTurnId === input.continueProviderTurnId) sawContinueTurn = true;
    }
    if (!sawContinueTurn) return false;
  }
  return true;
};

export const hasRunTransferBlockerInTx = Effect.fn("MainContextEvidence.hasBlocker")(function* (
  run: Pick<RunRow, "threadId" | "botId" | "conversationId">,
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [blocker] = yield* sql<{ readonly blocked: number }>`
    SELECT 1 AS blocked WHERE
      EXISTS (
        SELECT 1 FROM exodus_runs AS queued
        WHERE queued.thread_id = ${run.threadId} AND queued.run_id <> ${runId}
          AND json_extract(queued.payload_json, '$.steerWhenReadyRunId') = ${runId}
          AND queued.status NOT IN ('cancelled', 'rolled_back')
      )
      OR EXISTS (
        SELECT 1 FROM exodus_runtime_interactions AS interaction
        WHERE interaction.run_id = ${runId}
          OR (interaction.thread_id = ${run.threadId} AND interaction.status = 'pending')
      )
      OR EXISTS (
        SELECT 1 FROM exodus_project_grant_requests AS grant_req
        WHERE (
            grant_req.bot_id = ${run.botId} AND grant_req.conversation_id = ${run.conversationId}
            AND grant_req.target_kind IN ('main_project_switch', 'project_access')
            AND grant_req.status = 'pending'
          )
          OR (
            grant_req.pending_payload_json IS NOT NULL AND (
              json_extract(grant_req.pending_payload_json, '$.operation.runId') = ${runId}
              OR json_extract(grant_req.pending_payload_json, '$.actor.runId') = ${runId}
            )
          )
      )
      OR EXISTS (SELECT 1 FROM exodus_runtime_subagents WHERE run_id = ${runId})
      OR EXISTS (SELECT 1 FROM exodus_work_attempts WHERE parent_run_id = ${runId} OR run_id = ${runId})
      OR EXISTS (SELECT 1 FROM exodus_extension_requests WHERE run_id = ${runId})
      OR EXISTS (SELECT 1 FROM exodus_compaction_records WHERE settled_run_id = ${runId})
      OR EXISTS (
        SELECT 1 FROM exodus_checkpoints AS checkpoint
        WHERE checkpoint.run_id = ${runId} AND (
          checkpoint.status NOT IN ('ready', 'missing')
          OR NOT json_valid(checkpoint.payload_json)
          OR json_type(checkpoint.payload_json, '$.files') <> 'array'
          OR json_array_length(checkpoint.payload_json, '$.files') > 0
          OR COALESCE(json_extract(checkpoint.payload_json, '$.filesTotal.files'), 0) <> 0
        )
      )
      OR EXISTS (SELECT 1 FROM exodus_document_reply_edits WHERE run_id = ${runId})
      OR EXISTS (SELECT 1 FROM exodus_workbench_revision_intents WHERE reply_run_id = ${runId})
      OR EXISTS (SELECT 1 FROM exodus_forks WHERE origin_cut_run_id = ${runId})
    LIMIT 1
  `;
  return blocker !== undefined;
});

export const canTransferMainRunInTx = Effect.fn("MainContextEvidence.canTransferRun")(function* (
  runId: RunId,
  toolCallId: string,
  phase: TransferPhase,
) {
  if (toolCallId.trim().length === 0 || toolCallId !== toolCallId.trim()) return false;
  const sql = yield* SqlClient.SqlClient;
  const [run] = yield* sql<RunRow>`
    SELECT r.run_id AS runId, r.thread_id AS threadId, r.status, r.completed_at AS completedAt,
      r.payload_json AS payloadJson, b.kind AS bindingKind, b.bot_id AS botId,
      b.conversation_id AS conversationId, c.kind AS conversationKind,
      t.payload_json AS threadPayloadJson, t.deleted_at AS threadDeletedAt,
      t.archived_at AS threadArchivedAt
    FROM exodus_runs AS r
    JOIN exodus_execution_bindings AS b ON b.thread_id = r.thread_id
    LEFT JOIN exodus_conversations AS c ON c.conversation_id = b.conversation_id
    LEFT JOIN exodus_threads AS t ON t.thread_id = r.thread_id
    WHERE r.run_id = ${runId} LIMIT 1
  `;
  const validatedRun = run === undefined ? undefined : validateRunRecord(run, phase);
  if (run === undefined || validatedRun === undefined) return false;
  if (yield* hasRunTransferBlockerInTx(run, runId)) return false;

  const messageRows = yield* sql<MessageRow>`
    SELECT message_id AS messageId, thread_id AS threadId, role, streaming,
      payload_json AS payloadJson
    FROM exodus_messages WHERE run_id = ${runId}
  `;
  const emptyAssistantMessageIds = validateMessages(
    messageRows,
    run.threadId,
    validatedRun.userMessageId,
  );
  if (emptyAssistantMessageIds === undefined) return false;

  const timelineRows = yield* sql<TimelineItemRow>`
    SELECT turn_item_id AS turnItemId, thread_id AS threadId, node_id AS nodeId,
      provider_turn_id AS providerTurnId, parent_item_id AS parentItemId, ordinal, type, status,
      payload_json AS payloadJson
    FROM exodus_timeline_items WHERE run_id = ${runId} ORDER BY ordinal ASC, turn_item_id ASC
  `;
  const timeline = validateTimelineItems(timelineRows, {
    threadId: run.threadId,
    runId,
    userMessageId: validatedRun.userMessageId,
    toolCallId,
    phase,
    emptyAssistantMessageIds,
  });
  if (timeline === undefined) return false;

  const nodeRows = yield* sql<ExecutionNodeRow>`
    SELECT node_id AS nodeId, thread_id AS threadId, kind, status, payload_json AS payloadJson
    FROM exodus_execution_nodes WHERE run_id = ${runId}
  `;
  if (!validateExecutionNodes(nodeRows, run.threadId, phase, timeline)) return false;

  const attemptRows = yield* sql<RunAttemptRow>`
    SELECT attempt_id AS attemptId, thread_id AS threadId, status
    FROM exodus_run_attempts WHERE run_id = ${runId}
  `;
  const turnRows =
    attemptRows.length === 0
      ? []
      : yield* sql<RuntimeTurnRow>`
          SELECT provider_turn_id AS providerTurnId, thread_id AS threadId, status,
            payload_json AS payloadJson
          FROM exodus_runtime_turns
          WHERE run_attempt_id IN ${sql.in(attemptRows.map((attempt) => attempt.attemptId))}
        `;
  return validateAttemptsAndTurns(attemptRows, turnRows, {
    threadId: run.threadId,
    activeAttemptId: validatedRun.activeAttemptId,
    phase,
    continueProviderTurnId: timeline.continueProviderTurnId,
  });
});
