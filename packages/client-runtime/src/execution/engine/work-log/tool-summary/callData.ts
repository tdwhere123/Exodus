import type { ExodusMcpToolSummaryAction } from "@exodus/shared/exodusMcpToolPresentation";
import type { MFunctionType } from "gt-i18n/types";

interface ToolCallData {
  readonly input: Record<string, unknown> | undefined;
  readonly output: Record<string, unknown> | undefined;
}

export type ToolSummaryFormatters = Partial<
  Record<
    ExodusMcpToolSummaryAction,
    (context: {
      readonly completed: ReadonlyArray<ToolCallData>;
      readonly selected: ReadonlyArray<ToolCallData>;
      readonly done: boolean;
      readonly entityIds: (key: string) => ReadonlyArray<string | undefined>;
      readonly projectIds: ReadonlyArray<string | undefined>;
      readonly threadIds: ReadonlyArray<string | undefined>;
      readonly resolve: MFunctionType;
    }) => string | { label: string; failedCount: number }
  >
>;

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function id(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

interface ToolResult {
  readonly data?: Record<string, unknown>;
  readonly failed: boolean;
}

export function readResult(value: unknown, depth = 0): ToolResult {
  if (depth > 4) return { failed: false };
  if (typeof value === "string") {
    try {
      return readResult(JSON.parse(value), depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    let data: ToolResult["data"];
    let failed = false;
    for (const block of value) {
      const record = asRecord(block);
      const text = record?.text ?? asRecord(record?.content)?.text;
      const result = readResult(asRecord(text)?.text ?? text, depth + 1);
      data ??= result.data;
      failed ||= result.failed;
    }
    return { ...(data ? { data } : {}), failed };
  }
  const record = asRecord(value);
  if (!record) return { failed: false };
  const failed =
    record.isError === true ||
    record.is_error === true ||
    (typeof record._tag === "string" && /(?:Error|Failure)$/.test(record._tag)) ||
    record.error != null;
  const content = record.structuredContent ?? record.content;
  if (content !== undefined) {
    const result = readResult(content, depth + 1);
    return { ...(result.data ? { data: result.data } : {}), failed: failed || result.failed };
  }
  return { data: record, failed };
}

export function readInput(value: unknown): Record<string, unknown> | undefined {
  const input = readResult(value).data;
  // Historical Cursor items retain the MCP args envelope.
  return input && typeof input.toolName === "string" ? asRecord(input.args) : input;
}

export function countEntities(ids: ReadonlyArray<string | undefined>): number {
  return (
    new Set(ids.filter((value) => value !== undefined)).size +
    ids.filter((value) => value === undefined).length
  );
}
