import type { MaintenanceCompactionOutcome } from "@exodus/provider-core/server/ProviderAdapter";
import type { RunId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { loadPinnedPiPackage } from "../execution/pinnedPiPackage.ts";

type CompletedCompaction = Extract<MaintenanceCompactionOutcome, { status: "completed" }>;

export const reconcileIdleCompaction = Effect.fn("PiSession.reconcileIdleCompaction")(function* (
  sessionFile: string,
  previousLeafId: string,
  settledRunId: RunId,
  afterTokenCount?: number,
): Effect.fn.Return<CompletedCompaction | undefined, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const jsonl = yield* fs.readFileString(sessionFile).pipe(Effect.orElseSucceed(() => undefined));
  if (jsonl === undefined) return undefined;
  const { parseSessionEntries, buildSessionProjection, estimateTokens } =
    yield* Effect.sync(loadPinnedPiPackage);
  const entries = parseSessionEntries(jsonl).flatMap((entry) =>
    entry.type === "session" ? [] : [entry],
  );
  const claim = entries.find(
    (entry) =>
      entry.type === "custom" &&
      entry.customType === "exodus_idle_compaction" &&
      entry.data === settledRunId &&
      entry.parentId === previousLeafId,
  );
  if (claim === undefined) return undefined;
  const compactions = entries.filter(
    (entry) => entry.type === "compaction" && entry.parentId === claim.id,
  );
  const [entry] = compactions;
  if (entry?.type !== "compaction" || compactions.length !== 1) return undefined;
  const completedAt = Option.getOrUndefined(DateTime.make(entry.timestamp));
  if (completedAt === undefined) return undefined;

  const byId = new Map(entries.map((value) => [value.id, value]));
  const coveredUserEntryIds: string[] = [];
  const visited = new Set<string>();
  let cursor = byId.get(previousLeafId);
  let collect = entry.firstKeptEntryId === null;
  while (cursor !== undefined && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (collect && cursor.type === "message" && cursor.message.role === "user") {
      coveredUserEntryIds.push(cursor.id);
    }
    if (cursor.id === entry.firstKeptEntryId) collect = true;
    cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
  }
  return {
    status: "completed",
    sessionFile,
    entryId: entry.id,
    firstKeptEntryId: entry.firstKeptEntryId,
    summaryText: entry.summary,
    beforeTokenCount: entry.tokensBefore,
    afterTokenCount:
      afterTokenCount ??
      buildSessionProjection(entries, entry.id, byId).messages.reduce(
        (total, message) => total + estimateTokens(message),
        0,
      ),
    coveredUserEntryIds,
    completedAt,
  };
});
