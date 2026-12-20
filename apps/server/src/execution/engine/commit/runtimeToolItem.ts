// Compatibility materialization for timeline readers, owned by the Run commit boundary.
import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import type {
  NodeId,
  TurnItemId,
  ThreadId,
  RunId,
  ProviderThreadId,
  ProviderTurnId,
  ProviderDriverKind,
} from "@exodus/contracts/protocol/identity";
import { mcpToolPresentation } from "@exodus/provider-core/server/mcpToolPresentation";
import { isWorkspaceImagePreviewPath } from "@exodus/shared/filePreview";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function runtimeToolIdentity(event: {
  readonly driver: ProviderDriverKind;
  readonly toolCallId: string;
  readonly parentToolCallId?: string | undefined;
}) {
  const ref = { driver: event.driver, nativeItemId: event.toolCallId };
  return {
    itemId: derive.turnItemFromProviderItem(ref),
    nodeId: derive.nodeFromProviderItem(ref),
    parentItemId: event.parentToolCallId
      ? derive.turnItemFromProviderItem({
          driver: event.driver,
          nativeItemId: event.parentToolCallId,
        })
      : null,
  };
}

export function buildToolTurnItem(input: {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly parentItemId: TurnItemId | null;
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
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
    threadId: input.threadId,
    runId: input.runId,
    nodeId: input.nodeId,
    providerThreadId: input.providerThreadId,
    providerTurnId: input.providerTurnId,
    nativeItemRef: {
      driver: input.driver,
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
      input.driver === "pi" &&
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
