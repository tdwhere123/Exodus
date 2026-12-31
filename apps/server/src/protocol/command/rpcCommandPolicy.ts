import type { ChatAttachment } from "@exodus/contracts/content";
import type { ExecutionRun } from "@exodus/contracts/execution";
import type {
  CommandError,
  CommandResultFor,
  ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { latestExecutedRun } from "@exodus/shared/executionThreadError";
import type * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export type PreconditionError = Extract<
  CommandError,
  {
    readonly _tag:
      | "configuration_unavailable"
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied"
      | "PersonaIntegrityError"
      | "PersonaDocumentTooLargeError"
      | "internal_fault";
  }
>;

export type PureCommandWrite<K extends ExodusCommandTag = ExodusCommandTag> = Effect.Effect<
  {
    readonly value: CommandResultFor<K>;
    readonly changes: ReadonlyArray<DomainProjectionChange>;
    readonly effects: readonly [];
  },
  PreconditionError | SqlError,
  SqlClient.SqlClient
>;

export type TerminalRunStatus = Extract<
  ExecutionRun["status"],
  "completed" | "failed" | "cancelled" | "interrupted" | "rolled_back"
>;

export function isProviderSignOutPrompt(message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}): boolean {
  return message.attachments.length === 0 && message.text.trim().toLowerCase() === "/logout";
}

/** A run that still owns the thread's provider turn. */
export const ACTIVE_RUN_STATUSES = [
  "preparing",
  "starting",
  "running",
  "waiting",
] as const satisfies ReadonlyArray<ExecutionRun["status"]>;

/** A run that still owns the thread's provider turn. */
export function isActiveRun(run: ExecutionRun): boolean {
  return (ACTIVE_RUN_STATUSES as ReadonlyArray<ExecutionRun["status"]>).includes(run.status);
}

export function isTerminalRunStatus(status: ExecutionRun["status"]): status is TerminalRunStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

export function latestActiveRun(projection: {
  readonly runs: ReadonlyArray<ExecutionRun>;
}): ExecutionRun | undefined {
  return projection.runs
    .filter(isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

/** The run a follow-up to a finished child binds to: the latest active one, else the last that ran. */
export function followUpOwnerRun(runs: ReadonlyArray<ExecutionRun>): ExecutionRun | null {
  return (
    runs.filter(isActiveRun).toSorted((a, b) => b.ordinal - a.ordinal)[0] ?? latestExecutedRun(runs)
  );
}
