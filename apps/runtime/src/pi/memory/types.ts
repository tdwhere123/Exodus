import type { SourceRef } from "@exodus/contracts";

/** Principal for a memory resolve. Minimal V1 stub shape. */
export type MemoryPrincipal = {
  readonly profileId: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly workerId?: string;
  readonly grantRevision: string;
};

/** One bounded memory item as delivered into a context snapshot. */
export type BoundedMemoryItem = {
  readonly itemId: string;
  readonly text: string;
  /** Stable sort key; lower first. */
  readonly order: number;
  readonly authVersion: string;
  readonly sourceRefs: readonly SourceRef[];
};

/**
 * Actual bounded inputs fixed for one model request.
 * Persisted wholesale for resume/retry; pointers alone are not enough.
 */
export type ContextSnapshot = {
  readonly contextSnapshotId: string;
  readonly grantRevision: string;
  readonly status: "disabled" | "unavailable" | "empty" | "partial" | "delivered" | "refused";
  readonly items: readonly BoundedMemoryItem[];
  /** Concatenated ordered texts as injected (canonical form for hash compare). */
  readonly injectedText: string;
};

export type ResolveContextInput = {
  readonly principal: MemoryPrincipal;
  readonly queryText: string;
  readonly tokenBudget: number;
};

export type MemoryBridge = {
  capabilities(): { readonly enabled: boolean; readonly kind: "fake" | "disabled" };
  resolveContext(input: ResolveContextInput): Promise<ContextSnapshot>;
};
