import { readToolOutputImage } from "@exodus/shared/toolOutput";
import * as Predicate from "effect/Predicate";

import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
} from "../protocol/rpc.ts";

const MAX_STRUCTURED_TOOL_OUTPUT_BYTES = 64 * 1024;

export interface PiCommandOutputDelta {
  readonly totalBytes: number;
  readonly chunk: string | null;
}

export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (recordField(block, "type") !== "text") return [];
      const text = recordString(block, "text");
      return text === undefined ? [] : [text];
    })
    .join("");
}

function isBoundedStructuredToolValue(value: unknown): boolean {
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
  if (isMcpResult) structured = recordField(structured, "structuredContent");
  if (typeof structured === "string" && structured === contentText(content)) structured = undefined;
  if (toolName === "read" && Predicate.isObject(structured)) {
    const image = readToolOutputImage(structured);
    const note =
      recordString(
        content.find((b) => recordField(b, "type") === "text"),
        "text",
      ) ?? "";
    if (
      image !== null &&
      Object.keys(structured).every((k) => ["type", "data", "mimeType", "note"].includes(k)) &&
      recordString(structured, "note") === note &&
      content.some((b) => {
        const match = readToolOutputImage(b);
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
    content.every((b) => recordField(b, "type") === "text")
  ) {
    const text = contentText(content);
    return text.length > 0 ? text : undefined;
  }
  return { content, ...(structured === undefined ? {} : { structuredContent: structured }) };
}

export function piCommandOutputDelta(result: unknown, previousBytes: number): PiCommandOutputDelta {
  const tail = Buffer.from(contentText(recordField(result, "content")), "utf8");
  const totalBytes =
    recordNumber(recordField(recordField(result, "details"), "truncation"), "totalBytes") ??
    tail.length;
  if (totalBytes <= previousBytes) return { totalBytes, chunk: null };
  let start = Math.max(0, tail.length - (totalBytes - previousBytes));
  while (start < tail.length && (tail[start]! & 0xc0) === 0x80) start++;
  const chunk = tail.subarray(start).toString("utf8");
  return { totalBytes, chunk: chunk.length > 0 ? chunk : null };
}
