import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import { mcpToolPresentation } from "@exodus/provider-core/server/mcpToolPresentation";
import { isWorkspaceImagePreviewPath } from "@exodus/shared/filePreview";
import { readToolOutputImage } from "@exodus/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcRecord,
} from "../protocol/rpc.ts";
import {
  baseItemFields,
  contentText,
  emitItemNode,
  type PiTurnProjectionContext,
} from "./streamProjection.ts";
import {
  emitSubagentTasks,
  type PiSubagentProjectionContext,
  type PiSubagentTurnState,
} from "./subagentProjection.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");
const MAX_STRUCTURED_TOOL_OUTPUT_BYTES = 64 * 1024;

export interface PiToolTurnState extends PiSubagentTurnState {
  readonly toolArgs: Map<string, unknown>;
  readonly commandOutputBytes: Map<string, number>;
  readonly interrupted: boolean;
}

export interface PiCommandOutputDelta {
  readonly totalBytes: number;
  readonly chunk: string | null;
}

export function isBoundedStructuredToolValue(value: unknown): boolean {
  let bytes = MAX_STRUCTURED_TOOL_OUTPUT_BYTES;
  let nodes = 4_096;
  const visit = (entry: unknown, depth: number): boolean => {
    if (depth > 32 || --nodes < 0 || bytes < 0) return false;
    if (Array.isArray(entry)) {
      bytes -= 2 + entry.length;
      return entry.every((item) => visit(item, depth + 1));
    }
    if (Predicate.isObject(entry)) {
      bytes -= 2;
      for (const key in entry) {
        if (!Object.hasOwn(entry, key)) continue;
        if (key.length > bytes) return false;
        bytes -= Buffer.byteLength(JSON.stringify(key), "utf8") + 2;
        if (!visit(entry[key], depth + 1)) return false;
      }
      return bytes >= 0;
    }
    if (typeof entry === "string" && entry.length > bytes) return false;
    bytes -= Buffer.byteLength(JSON.stringify(entry) ?? "null", "utf8");
    return bytes >= 0;
  };
  return visit(value, 0);
}

export function piToolOutput(result: unknown, toolName: string): unknown {
  const rawContent = recordField(result, "content");
  const content = Array.isArray(rawContent)
    ? rawContent
    : typeof rawContent === "string"
      ? [{ type: "text", text: rawContent }]
      : [];
  let structured = recordField(result, "structuredContent");
  const details = recordField(result, "details");
  const isMcpResult =
    toolName.startsWith("mcp__") &&
    recordString(details, "server") !== undefined &&
    recordString(details, "tool") !== undefined &&
    Array.isArray(recordField(structured, "content"));
  if (isMcpResult) {
    structured = recordField(structured, "structuredContent");
  }
  if (typeof structured === "string" && structured === contentText(content)) {
    structured = undefined;
  }
  // Native read mirrors image/note in structured output; drop only that mirror, retaining extension metadata.
  if (toolName === "read" && Predicate.isObject(structured)) {
    const image = readToolOutputImage(structured);
    const note =
      recordString(
        content.find((block) => recordField(block, "type") === "text"),
        "text",
      ) ?? "";
    if (
      image !== null &&
      Object.keys(structured).every((key) => ["type", "data", "mimeType", "note"].includes(key)) &&
      recordString(structured, "note") === note &&
      content.some((block) => {
        const match = readToolOutputImage(block);
        return match !== null && match.mimeType === image.mimeType && match.data === image.data;
      })
    ) {
      structured = undefined;
    }
  }
  if (structured !== undefined && !isBoundedStructuredToolValue(structured)) {
    return {
      content: [
        ...content,
        {
          type: "text",
          text: "Structured output omitted because it exceeds the stored result limit.",
        },
      ],
    };
  }
  if (
    !isMcpResult &&
    structured === undefined &&
    content.every((block) => recordField(block, "type") === "text")
  ) {
    const text = contentText(content);
    return text.length > 0 ? text : undefined;
  }
  return {
    content,
    ...(structured === undefined ? {} : { structuredContent: structured }),
  };
}

// Pi resends the whole output tail on every update; stored snapshots grow quadratically.
export function piCommandOutputDelta(result: unknown, previousBytes: number): PiCommandOutputDelta {
  const text = contentText(recordField(result, "content"));
  const tail = Buffer.from(text, "utf8");
  const totalBytes =
    recordNumber(recordField(recordField(result, "details"), "truncation"), "totalBytes") ??
    tail.length;
  if (totalBytes <= previousBytes) {
    return { totalBytes, chunk: null };
  }
  let start = Math.max(0, tail.length - (totalBytes - previousBytes));
  while (start < tail.length && (tail[start]! & 0xc0) === 0x80) start++;
  const chunk = tail.subarray(start).toString("utf8");
  return { totalBytes, chunk: chunk.length > 0 ? chunk : null };
}

export function piViewedImagePath(toolName: string, args: unknown): string | undefined {
  if (toolName !== "read") return undefined;
  const readPath = (recordString(args, "path") ?? recordString(args, "file_path"))?.trim();
  return readPath &&
    readPath.length <= 4096 &&
    !/[\r\n]/.test(readPath) &&
    isWorkspaceImagePreviewPath(readPath)
    ? readPath
    : undefined;
}

function buildPiToolTurnItem(input: {
  readonly base: ReturnType<typeof baseItemFields>;
  readonly status: "running" | "completed" | "failed" | "interrupted";
  readonly completedAt: DateTime.Utc | null;
  readonly toolName: string;
  readonly args: unknown;
  readonly resultRecord: unknown;
  readonly isError: boolean;
}): Extract<
  OrchestrationV2TurnItem,
  { type: "command_execution" | "file_change" | "dynamic_tool" }
> {
  const { base, status, completedAt, toolName, args, resultRecord, isError } = input;
  const outputText = contentText(recordField(resultRecord, "content"));
  const shared = { ...base, status, completedAt } as const;
  if (toolName === "bash" || toolName === "powershell") {
    const exitCode =
      recordNumber(recordField(resultRecord, "structuredContent"), "exit_code") ??
      recordNumber(recordField(resultRecord, "details"), "exitCode");
    return {
      ...shared,
      title: toolName,
      type: "command_execution",
      input: recordString(args, "command") ?? "",
      ...(outputText.length > 0 ? { output: outputText } : {}),
      ...(exitCode === undefined ? {} : { exitCode }),
    };
  }
  if (toolName === "edit" || toolName === "write") {
    const fileName = recordString(args, "path") ?? recordString(args, "file_path");
    if (fileName !== undefined) {
      const diffStr =
        recordString(recordField(resultRecord, "details"), "patch") ??
        (isError && outputText.trim().length > 0 ? outputText : undefined);
      const newStr = toolName === "write" ? recordString(args, "content") : undefined;
      return {
        ...shared,
        title: toolName,
        type: "file_change",
        fileName,
        ...(diffStr === undefined ? {} : { diffStr }),
        ...(newStr === undefined ? {} : { newStr }),
      };
    }
  }
  const output = piToolOutput(resultRecord, toolName);
  const viewedImagePath = piViewedImagePath(toolName, args);
  return {
    ...shared,
    title: toolName,
    type: "dynamic_tool",
    ...mcpToolPresentation({ toolName }),
    toolName,
    input: args ?? {},
    ...(output === undefined ? {} : { output }),
    ...(viewedImagePath === undefined ? {} : { viewedImagePath }),
  };
}

export function emitCommandOutputDelta(
  ctx: PiTurnProjectionContext,
  turn: PiToolTurnState,
  toolCallId: string,
  result: unknown,
): Effect.Effect<void> {
  return Effect.suspend(() => {
    const previousBytes = turn.commandOutputBytes.get(toolCallId) ?? 0;
    const { totalBytes, chunk } = piCommandOutputDelta(result, previousBytes);
    turn.commandOutputBytes.set(toolCallId, totalBytes);
    if (chunk === null) return Effect.void;
    return ctx.emit({
      type: "command_output.delta",
      driver: PI_DRIVER_KIND,
      threadId: turn.turnInput.threadId,
      itemId: ctx.derive.turnItemFromProviderItem({
        driver: PI_DRIVER_KIND,
        nativeItemId: toolCallId,
      }),
      chunk,
    });
  });
}

export const emitToolItem =
  /* Tool execution phases share the enclosing event pump boundary. */
  Effect.fnUntraced(function* (
    ctx: PiSubagentProjectionContext,
    turn: PiToolTurnState,
    event: PiRpcRecord,
    phase: "start" | "update" | "end",
  ) {
    const toolCallId = recordString(event, "toolCallId");
    const toolName = recordString(event, "toolName") ?? "tool";
    // Pi tags every phase of a call made through ctx.executeTool, such as from a codemode script.
    const parentToolCallId = recordString(event, "parentToolCallId");
    if (toolCallId === undefined) return;
    if (phase === "update" && (toolName === "bash" || toolName === "powershell")) {
      yield* emitCommandOutputDelta(ctx, turn, toolCallId, event["partialResult"]);
      return;
    }
    if (phase === "start") {
      turn.toolArgs.set(toolCallId, event["args"]);
    }
    const args = event["args"] ?? turn.toolArgs.get(toolCallId);
    const emittedAt = yield* DateTime.now;
    const startedAt = turn.toolStartedAt.get(toolCallId) ?? emittedAt;
    turn.toolStartedAt.set(toolCallId, startedAt);
    const completed = phase === "end";
    const isError = event["isError"] === true;
    const resultRecord = completed ? event["result"] : event["partialResult"];
    const status = completed
      ? isError
        ? turn.interrupted
          ? "interrupted"
          : "failed"
        : "completed"
      : "running";
    const base = baseItemFields(
      ctx.derive,
      turn,
      toolCallId,
      startedAt,
      emittedAt,
      parentToolCallId,
    );
    yield* emitItemNode(
      ctx,
      turn,
      toolCallId,
      "tool_call",
      status,
      startedAt,
      completed ? emittedAt : null,
      parentToolCallId,
    );
    const turnItem = buildPiToolTurnItem({
      base,
      status,
      completedAt: completed ? emittedAt : null,
      toolName,
      args,
      resultRecord,
      isError,
    });
    yield* ctx.emit({
      type: "turn_item.updated",
      driver: PI_DRIVER_KIND,
      turnItem,
    });
    if (turnItem.type === "dynamic_tool" && toolName === "subagent") {
      yield* emitSubagentTasks(ctx, turn, toolCallId, resultRecord, completed);
    }
  });
