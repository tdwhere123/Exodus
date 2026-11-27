import type { CompactionRecord, HandoffExcludedSource } from "@exodus/contracts/conversation";
import type { SourceRef } from "@exodus/contracts/source";

import type { PinnedSourceRevision } from "../../execution/context/contextMaterial.ts";

export interface HandoffReference extends PinnedSourceRevision {
  readonly category: "handoff_exchange" | "explicit_reference";
}

export interface HandoffPlan {
  readonly constituentSources: ReadonlyArray<PinnedSourceRevision>;
  readonly references: ReadonlyArray<HandoffReference>;
}

export const MAX_HANDOFF_EXCHANGES = 12;
const MAX_EXCHANGE_CHARS = 12_000;

export function pinSource({ sourceId, revision, digest }: SourceRef): PinnedSourceRevision {
  return { sourceId, revision, digest };
}

export function selectHandoffExchanges<T extends { readonly text: string }>(
  newestFirst: ReadonlyArray<T>,
) {
  let available = MAX_EXCHANGE_CHARS;
  const selected: T[] = [];
  for (const exchange of newestFirst) {
    if (selected.length === MAX_HANDOFF_EXCHANGES) break;
    if (exchange.text.length > available) continue;
    selected.push(exchange);
    available -= exchange.text.length;
  }
  return selected.reverse();
}

export interface HandoffSelection {
  readonly compaction: CompactionRecord | null;
  readonly plan: HandoffPlan;
  readonly excluded: ReadonlyArray<HandoffExcludedSource>;
  readonly summaryDroppedReason: string | null;
}
