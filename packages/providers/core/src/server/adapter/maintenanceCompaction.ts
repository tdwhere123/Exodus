import type { ExecutionProviderThread } from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";

interface MaintenanceCompactionInput {
  readonly providerThread: ExecutionProviderThread;
  readonly settledRunId: RunId;
  readonly operationId: string;
  /** Exclusive deadline for starting the provider request. A warm-cache caller uses the measured cache expiry. */
  readonly startDeadlineMs: number;
}

export type MaintenanceCompactionOutcome =
  | {
      readonly status: "completed";
      readonly sessionFile: string;
      readonly entryId: string;
      readonly firstKeptEntryId: string | null;
      readonly summaryText: string;
      readonly beforeTokenCount: number;
      readonly afterTokenCount: number | null;
      readonly coveredUserEntryIds: readonly string[];
      readonly completedAt: DateTime.Utc;
    }
  | { readonly status: "skipped" | "cancelled" | "failed" | "unknown"; readonly reason: string };

export type CompactIdle = (
  input: MaintenanceCompactionInput,
) => Effect.Effect<MaintenanceCompactionOutcome>;

export interface AgentRuntimeCompactMaintenanceInput {
  readonly sessionId: string;
  readonly settledRunId: RunId;
  readonly operationId: string;
  readonly startDeadlineMs: number;
}

export type AgentRuntimeCompactOutcome = MaintenanceCompactionOutcome;

export interface AgentRuntimeCompactInput {
  readonly instructions?: string | undefined;
  readonly idleMaintenance?: AgentRuntimeCompactMaintenanceInput | undefined;
}

export interface AgentRuntimeCompactResult {
  readonly summary: string | null;
  readonly tokensBefore: number | null;
  readonly firstKeptEntryId: string | null;
  readonly empty: boolean;
  readonly outcome?: AgentRuntimeCompactOutcome | undefined;
}
