import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadShell,
} from "@exodus/contracts/execution";
import type { Project } from "@exodus/contracts/workspace";
import type { ProjectThreadAwarenessV2Input } from "@exodus/shared/agentAwareness";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

export type AgentAwarenessThread = ProjectThreadAwarenessV2Input["thread"] &
  Pick<
    OrchestrationV2ThreadShell,
    | "projectId"
    | "creationSource"
    | "latestRunCompletedAt"
    | "archivedAt"
    | "snoozedUntil"
    | "snoozedAt"
    | "activeRunId"
    | "latestRunId"
    | "hasActionableProposedPlan"
  >;

function toMillis(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

export function isSnoozed(
  thread: Pick<
    AgentAwarenessThread,
    "snoozedUntil" | "snoozedAt" | "latestRunCompletedAt" | "status" | "pendingRuntimeRequest"
  >,
  nowMs: number,
): boolean {
  const snoozedUntilMs = toMillis(thread.snoozedUntil);
  if (snoozedUntilMs === null || snoozedUntilMs <= nowMs) return false;
  const snoozedAtMs = toMillis(thread.snoozedAt);
  if (
    thread.pendingRuntimeRequest !== null &&
    (thread.pendingRuntimeRequest.kind !== "user_input" ||
      snoozedAtMs === null ||
      DateTime.toEpochMillis(thread.pendingRuntimeRequest.createdAt) > snoozedAtMs)
  ) {
    return false;
  }
  const completedAtMs = toMillis(thread.latestRunCompletedAt);
  const wokeOnError =
    thread.status === "failed" &&
    (snoozedAtMs === null || (completedAtMs !== null && completedAtMs > snoozedAtMs));
  return !wokeOnError;
}

export class AgentAwarenessPortError extends Schema.TaggedError<AgentAwarenessPortError>()(
  "AgentAwarenessPortError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Agent awareness runtime lookup failed.";
  }
}

export class AgentAwarenessRuntimePort extends Context.Service<
  AgentAwarenessRuntimePort,
  {
    readonly getThreadAwareness: (
      threadId: ThreadId,
    ) => Effect.Effect<AgentAwarenessThread | null, AgentAwarenessPortError>;
    readonly listAwarenessSnapshot: () => Effect.Effect<
      { readonly threads: ReadonlyArray<AgentAwarenessThread> },
      AgentAwarenessPortError
    >;
    readonly listLiveSubagentThreadIds: () => Effect.Effect<
      ReadonlyArray<ThreadId>,
      AgentAwarenessPortError
    >;
    readonly streamDomainEvents: Stream.Stream<
      OrchestrationV2DomainEvent,
      AgentAwarenessPortError
    >;
    readonly getProject: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<Project>, AgentAwarenessPortError>;
    readonly listProjects: () => Effect.Effect<
      { readonly projects: ReadonlyArray<Project> },
      AgentAwarenessPortError
    >;
  }
>()("@exodus/server/host/diagnostics/awarenessRuntimePorts/AgentAwarenessRuntimePort") {}
