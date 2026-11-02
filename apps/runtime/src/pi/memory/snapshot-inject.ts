import type { Context } from "@earendil-works/chord";
import type { JsonValue } from "@earendil-works/chord";
import type { Message } from "@earendil-works/pi-ai";
import {
  defineExtension,
  GenerationTask,
  hook,
  type Extension,
  type HookApi,
} from "@earendil-works/pi-durable";
import type { MemoryBridge, MemoryPrincipal, ContextSnapshot } from "./types.js";

/** Task memo key: full ContextSnapshot JSON (not pointers). */
export const CONTEXT_SNAPSHOT_MEMO = "exodus.contextSnapshot.v1";

export const MEMORY_SECTION_MARKER = "exodus.memory-segment";

export type SnapshotInjectOptions = {
  readonly memory: MemoryBridge;
  readonly principal: MemoryPrincipal;
  readonly tokenBudget?: number;
  /**
   * When true, ignore memo and always re-resolve (detectability / negative control).
   * Production path must leave this false.
   */
  readonly reResolveOnEveryRequest?: boolean;
  /** Observability for tests. */
  readonly onBeforeRequest?: (info: {
    reused: boolean;
    snapshot: ContextSnapshot;
    attemptMessages: number;
  }) => void;
};

function isSnapshot(value: unknown): value is ContextSnapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.contextSnapshotId === "string" &&
    typeof v.injectedText === "string" &&
    typeof v.grantRevision === "string" &&
    Array.isArray(v.items)
  );
}

function toMemoValue(snapshot: ContextSnapshot): JsonValue {
  return JSON.parse(JSON.stringify(snapshot)) as JsonValue;
}

/** Inject memory segment after leading system messages, before session user/assistant history. */
export function injectMemorySegment(
  messages: readonly Message[],
  snapshot: ContextSnapshot,
  now = Date.now(),
): Message[] {
  const segment: Message = {
    role: "user",
    content: `[${MEMORY_SECTION_MARKER}]\n${snapshot.injectedText}`,
    timestamp: now,
  };

  const withoutPrior = messages.filter((m) => {
    if (m.role !== "user") return true;
    const text =
      typeof m.content === "string"
        ? m.content
        : m.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    return !text.includes(`[${MEMORY_SECTION_MARKER}]`);
  });

  let insertAt = 0;
  while (insertAt < withoutPrior.length && withoutPrior[insertAt]?.role === "system") {
    insertAt += 1;
  }
  return [...withoutPrior.slice(0, insertAt), segment, ...withoutPrior.slice(insertAt)];
}

/**
 * Durable Extension: snapshot-then-inject via GenerationTask.beforeRequest.
 * First call resolves + memos the full snapshot; recovery/retry reuses the memo.
 */
export function createSnapshotInjectExtension(options: SnapshotInjectOptions): Extension {
  const tokenBudget = options.tokenBudget ?? 2000;

  return defineExtension({
    name: "exodus.snapshot-inject",
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async (request, api: HookApi, context: Context) => {
          let reused = false;
          let snapshot: ContextSnapshot | undefined;

          if (!options.reResolveOnEveryRequest) {
            const existing = await api.memo(CONTEXT_SNAPSHOT_MEMO, context);
            if (isSnapshot(existing)) {
              snapshot = existing;
              reused = true;
            }
          }

          if (!snapshot) {
            const queryText = extractLatestUserText(request.messages);
            const resolved = await options.memory.resolveContext({
              principal: options.principal,
              queryText,
              tokenBudget,
            });
            if (options.reResolveOnEveryRequest) {
              snapshot = resolved;
            } else {
              const stored = await api.memo(
                CONTEXT_SNAPSHOT_MEMO,
                toMemoValue(resolved),
                context,
              );
              snapshot = isSnapshot(stored) ? stored : resolved;
            }
          }

          options.onBeforeRequest?.({
            reused,
            snapshot,
            attemptMessages: request.messages.length,
          });

          return { messages: injectMemorySegment(request.messages, snapshot) };
        },
      }),
    ],
  });
}

function extractLatestUserText(messages: readonly Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    return m.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  }
  return "";
}
