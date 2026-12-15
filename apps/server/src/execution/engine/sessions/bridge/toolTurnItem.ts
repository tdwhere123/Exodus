/**
 * Maps runtime tool events into canonical `OrchestrationV2TurnItem` records.
 */
import type {
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
  ProviderRequestKind,
} from "@exodus/contracts/execution";
import {
  NonNegativeInt,
  PositiveInt,
  type NodeId,
  type ProviderDriverKind,
  type RuntimeRequestId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import { mcpToolPresentation } from "@exodus/provider-core/server/mcpToolPresentation";
import { isWorkspaceImagePreviewPath } from "@exodus/shared/filePreview";
import * as DateTime from "effect/DateTime";

import { type BridgeTurnContext, isRecord } from "./types.ts";

export function buildInteractionTurnItem(input: {
  readonly driver: ProviderDriverKind;
  readonly turn: BridgeTurnContext;
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly ordinal: number;
  readonly requestId: RuntimeRequestId;
  readonly approvalRequestKind: ProviderRequestKind;
  readonly event: Extract<AgentRuntimeEvent, { readonly type: "interaction.requested" }>;
}): OrchestrationV2TurnItem {
  const { event, requestId } = input;
  const base = {
    id: input.itemId,
    threadId: input.turn.threadId,
    runId: input.turn.runId,
    nodeId: input.nodeId,
    providerThreadId: input.turn.providerThread.id,
    providerTurnId: input.turn.providerTurn.id,
    nativeItemRef: { driver: input.driver, nativeId: event.requestId, strength: "strong" as const },
    parentItemId: null,
    ordinal: input.ordinal,
    status: "waiting" as const,
    title: event.title,
    startedAt: event.timestamp,
    completedAt: null,
    updatedAt: event.timestamp,
  };
  if (event.kind === "confirm") {
    return {
      ...base,
      type: "approval_request",
      requestId,
      requestKind: input.approvalRequestKind,
      prompt: event.message ?? event.title,
    };
  }
  const questions: ReadonlyArray<OrchestrationV2UserInputQuestion> = (
    event.askUserQuestions ?? [
      {
        id: event.requestId,
        header: event.title,
        question: event.message ?? event.title,
        options: (event.options ?? []).map((opt) => ({
          label: opt,
          description: opt,
          value: opt,
        })),
      },
    ]
  ).map((q) => ({
    id: q.id,
    header: q.header,
    question: q.question,
    options: q.options.map((o) => ({ label: o.label, description: o.description })),
  }));
  return { ...base, type: "user_input_request", requestId, questions };
}

export function buildSettledTokenUsage(
  event: Extract<AgentRuntimeEvent, { readonly type: "turn.settled" }>,
): OrchestrationV2ProviderTurnTokenUsage | undefined {
  const inTok = event.tokenUsage?.inputTokens;
  const outTok = event.tokenUsage?.outputTokens;
  const ctxUsage = event.contextUsage;
  const fallbackUsed = inTok !== undefined && outTok !== undefined ? inTok + outTok : undefined;
  const used = ctxUsage?.usedTokens ?? fallbackUsed;
  if (used === undefined) return undefined;
  return {
    usedTokens: NonNegativeInt.make(used),
    ...(ctxUsage?.maxTokens !== undefined
      ? { maxTokens: NonNegativeInt.make(ctxUsage.maxTokens) }
      : {}),
    ...(ctxUsage?.autoCompactThreshold !== undefined
      ? { autoCompactThreshold: PositiveInt.make(Math.max(1, ctxUsage.autoCompactThreshold)) }
      : {}),
    ...(ctxUsage?.promptCacheTtlMs !== undefined
      ? { promptCacheTtlMs: PositiveInt.make(Math.max(1, ctxUsage.promptCacheTtlMs)) }
      : {}),
    ...(ctxUsage?.promptCacheExpiresAt !== undefined
      ? { promptCacheExpiresAt: ctxUsage.promptCacheExpiresAt }
      : {}),
    ...(inTok !== undefined ? { inputTokens: inTok } : {}),
    ...(outTok !== undefined ? { outputTokens: outTok } : {}),
    ...(event.tokenUsage?.cachedInputTokens !== undefined
      ? { cachedInputTokens: event.tokenUsage.cachedInputTokens }
      : {}),
    ...(event.tokenUsage?.reasoningTokens !== undefined
      ? { reasoningOutputTokens: event.tokenUsage.reasoningTokens }
      : {}),
    updatedAt: DateTime.formatIso(event.timestamp),
  };
}

export function buildToolTurnItem(input: {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly parentItemId: TurnItemId | null;
  readonly turn: BridgeTurnContext;
  readonly ordinal: number;
  readonly status: "running" | "completed" | "failed" | "interrupted";
  readonly toolName: string;
  readonly toolCallId: string;
  readonly args: unknown;
  readonly startedAt: DateTime.Utc;
  readonly completedAt: DateTime.Utc | null;
  readonly updatedAt: DateTime.Utc;
  readonly isError?: boolean;
  readonly outputText?: string | undefined;
  readonly structuredOutput?: unknown;
  readonly details?: unknown;
}): OrchestrationV2TurnItem {
  const base = {
    id: input.itemId,
    threadId: input.turn.threadId,
    runId: input.turn.runId,
    nodeId: input.nodeId,
    providerThreadId: input.turn.providerThread.id,
    providerTurnId: input.turn.providerTurn.id,
    nativeItemRef: {
      driver: input.turn.providerThread.driver,
      nativeId: input.toolCallId,
      strength: "strong" as const,
    },
    parentItemId: input.parentItemId,
    ordinal: input.ordinal,
    status: input.status,
    title: input.toolName,
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    updatedAt: input.updatedAt,
  };
  const argsRec = isRecord(input.args) ? input.args : {};
  const detailsRec = isRecord(input.details) ? input.details : {};
  if (input.toolName === "bash" || input.toolName === "powershell") {
    const command = typeof argsRec["command"] === "string" ? argsRec["command"] : "";
    const location = detailsRec["exodusCommandLocation"];
    const executionLocation =
      input.toolName === "bash" &&
      input.turn.providerThread.driver === "pi" &&
      isRecord(location) &&
      typeof location["host"] === "string" &&
      location["host"].trim() &&
      typeof location["cwd"] === "string" &&
      location["cwd"].startsWith("/")
        ? { host: location["host"], cwd: location["cwd"] }
        : undefined;
    const exitCode =
      typeof detailsRec["exitCode"] === "number" && Number.isInteger(detailsRec["exitCode"])
        ? detailsRec["exitCode"]
        : undefined;
    return {
      ...base,
      type: "command_execution",
      input: command,
      ...(executionLocation ? { executionLocation } : {}),
      ...(input.outputText ? { output: input.outputText } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
    };
  }
  if (input.toolName === "edit" || input.toolName === "write") {
    const rawPath = argsRec["path"] ?? argsRec["file_path"];
    if (typeof rawPath === "string" && rawPath.trim().length > 0) {
      const diffStr =
        typeof detailsRec["patch"] === "string"
          ? detailsRec["patch"]
          : input.isError && input.outputText?.trim()
            ? input.outputText
            : undefined;
      return {
        ...base,
        type: "file_change",
        fileName: rawPath.trim(),
        ...(diffStr ? { diffStr } : {}),
      };
    }
  }
  const rawRead = input.toolName === "read" ? (argsRec["path"] ?? argsRec["file_path"]) : undefined;
  const trimmedRead = typeof rawRead === "string" ? rawRead.trim() : undefined;
  const viewedImagePath =
    trimmedRead &&
    trimmedRead.length <= 4096 &&
    !/[\r\n]/.test(trimmedRead) &&
    isWorkspaceImagePreviewPath(trimmedRead)
      ? trimmedRead
      : undefined;
  const presentation = mcpToolPresentation({
    toolName: input.toolName,
    ...(isRecord(input.details)
      ? {
          title: input.details["title"],
          serverName: input.details["serverName"],
          source: input.details["source"],
        }
      : {}),
  });
  return {
    ...base,
    ...presentation,
    type: "dynamic_tool",
    toolName: input.toolName,
    ...(viewedImagePath ? { viewedImagePath } : {}),
    input: input.args,
    ...(input.structuredOutput !== undefined
      ? { output: input.structuredOutput }
      : input.outputText
        ? { output: input.outputText }
        : {}),
  };
}
