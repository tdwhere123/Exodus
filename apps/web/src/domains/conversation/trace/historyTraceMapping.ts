import {
  BotHistoryContextResult,
  BotHistoryReadResult,
  BotHistorySearchResult,
  HistoryContextToolName,
  HistoryReadToolName,
  HistorySearchToolName,
  type BotHistoryEntry,
  type BotHistorySearchHit,
} from "@exodus/contracts/conversation";
import { parseHistoryLinkHref } from "@exodus/shared/historyLinks";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import type { ExecutionTraceTurnItem, HistoryTraceCitation } from "./traceTypes";

const decodeSearchResult = Schema.decodeUnknownOption(BotHistorySearchResult);
const decodeReadResult = Schema.decodeUnknownOption(BotHistoryReadResult);
const decodeContextResult = Schema.decodeUnknownOption(BotHistoryContextResult);

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function outputCandidates(output: unknown): readonly unknown[] {
  const parsed = parseJson(output);
  if (parsed === null || typeof parsed !== "object") return [];
  const wrapper = Array.isArray(parsed) ? { content: parsed } : parsed;
  if ("isError" in wrapper && wrapper.isError === true) return [];
  const content = "content" in wrapper && Array.isArray(wrapper.content) ? wrapper.content : [];
  return [
    "structuredContent" in wrapper ? parseJson(wrapper.structuredContent) : undefined,
    parsed,
    ...content.flatMap((entry) => (entry?.type === "text" ? [parseJson(entry.text)] : [])),
  ];
}

function historyEntries(
  toolId: string,
  output: unknown,
): readonly (BotHistoryEntry | BotHistorySearchHit)[] | null {
  for (const value of outputCandidates(output)) {
    if (toolId === HistorySearchToolName) {
      const result = decodeSearchResult(value);
      if (Option.isSome(result)) return result.value.hits;
    } else if (toolId === HistoryReadToolName) {
      const result = decodeReadResult(value);
      if (Option.isSome(result)) return result.value.entries;
    } else {
      const result = decodeContextResult(value);
      if (Option.isSome(result)) return [result.value.target, ...result.value.entries];
    }
  }
  return null;
}

function historyCitations(toolId: string, output: unknown): readonly HistoryTraceCitation[] | null {
  const entries = historyEntries(toolId, output);
  if (entries === null) return null;

  const citations = new Map<string, HistoryTraceCitation>();
  for (const entry of entries) {
    if (citations.has(entry.link)) continue;
    const link = parseHistoryLinkHref(entry.link);
    if (!link) continue;
    const excerpt = ("snippet" in entry ? entry.snippet : entry.text).replace(/\s+/g, " ").trim();
    citations.set(entry.link, {
      href: entry.link,
      link,
      conversationTitle: entry.conversationTitle,
      excerpt: excerpt.length <= 220 ? excerpt : `${excerpt.slice(0, 219).trimEnd()}…`,
      createdAt: entry.createdAt,
    });
  }
  return entries.length > 0 && citations.size === 0 ? null : [...citations.values()];
}

function historyInputDetail(input: unknown, resolve: MessageResolver): string {
  const parsed = parseJson(input);
  if (parsed === null || typeof parsed !== "object") return "";
  const labels = [
    ["query", (value: string) => msg("Query: {value}", { value })],
    ["scope", (value: string) => msg("Scope: {value}", { value })],
    ["from", (value: string) => msg("From: {value}", { value })],
    ["to", (value: string) => msg("To: {value}", { value })],
    ["conversationId", (value: string) => msg("Conversation: {value}", { value })],
    ["bindingId", (value: string) => msg("Segment: {value}", { value })],
    ["sourceId", (value: string) => msg("Source: {value}", { value })],
    ["turnItemId", (value: string) => msg("Timeline item: {value}", { value })],
    ["messageId", (value: string) => msg("Message: {value}", { value })],
    ["roomSeq", (value: string) => msg("Room message: {value}", { value })],
  ] as const;
  const fields = parsed as Record<string, unknown>;
  return labels
    .flatMap(([key, label]) => {
      const value = fields[key];
      return typeof value === "string" || typeof value === "number"
        ? [resolve(label(String(value)))]
        : [];
    })
    .join("\n");
}

export function mapHistoryTrace(
  toolId: string | null,
  item: Extract<ExecutionTraceTurnItem, { type: "dynamic_tool" }>,
  resolve: MessageResolver,
) {
  if (
    toolId !== HistorySearchToolName &&
    toolId !== HistoryReadToolName &&
    toolId !== HistoryContextToolName
  )
    return null;
  return {
    kind: toolId === HistorySearchToolName ? ("search" as const) : ("read" as const),
    detail: historyInputDetail(item.input, resolve),
    citations: historyCitations(toolId, item.output),
  };
}
