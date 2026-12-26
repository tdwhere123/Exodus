import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { BindingId, BotId, WorkItemId } from "../../protocol/identity/ids.ts";

export const LOCAL_TARGET_ENVIRONMENT = "local" as const;

export const WorkTargetEnvironmentId = Schema.Union([
  Schema.Literal(LOCAL_TARGET_ENVIRONMENT),
  EnvironmentId,
]);
export type WorkTargetEnvironmentId = typeof WorkTargetEnvironmentId.Type;

export const WorkWorkspaceStrategy = Schema.Literals([
  "project_root",
  "worktree",
  "isolated_scratch",
]);
export type WorkWorkspaceStrategy = typeof WorkWorkspaceStrategy.Type;

export const WorkCompletionWake = Schema.Literals(["origin", "never"]);
export type WorkCompletionWake = typeof WorkCompletionWake.Type;

/** Unknown token or cost stays null. A missing measurement is not zero. */
export const RemoteUsageReport = Schema.Struct({
  inputTokens: Schema.NullOr(NonNegativeInt),
  outputTokens: Schema.NullOr(NonNegativeInt),
  costUnits: Schema.NullOr(Schema.Number),
});
export type RemoteUsageReport = typeof RemoteUsageReport.Type;

export const RemotePendingInteraction = Schema.Struct({
  returnId: TrimmedNonEmptyString,
  kind: Schema.Literals(["approval", "question"]),
  audience: Schema.Literals(["user", "bot"]),
  prompt: TrimmedNonEmptyString,
});
export type RemotePendingInteraction = typeof RemotePendingInteraction.Type;

export const RemoteRunLocator = Schema.Struct({
  environmentId: EnvironmentId,
  workspacePath: Schema.optionalKey(TrimmedNonEmptyString),
  remoteProjectId: Schema.NullOr(ProjectId),
  bindingId: Schema.NullOr(BindingId),
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  diffRef: Schema.NullOr(TrimmedNonEmptyString),
  /** Controller-owned, frozen only when an authorized terminal receipt is published. */
  diffArtifact: Schema.optionalKey(
    Schema.Struct({
      state: Schema.Literals(["changed", "unchanged"]),
      grants: Schema.Array(
        Schema.Struct({
          projectId: Schema.NullOr(Schema.String),
          revision: NonNegativeInt,
        }),
      ),
    }),
  ),
  commitRef: Schema.NullOr(TrimmedNonEmptyString),
  resultText: Schema.NullOr(TrimmedNonEmptyString),
  usage: Schema.NullOr(RemoteUsageReport),
  pendingInteractions: Schema.optionalKey(Schema.Array(RemotePendingInteraction)),
});
export type RemoteRunLocator = typeof RemoteRunLocator.Type;

export const WorkPlacement = Schema.Struct({
  targetEnvironmentId: WorkTargetEnvironmentId,
  remoteProjectId: Schema.NullOr(ProjectId),
  workspaceStrategy: WorkWorkspaceStrategy,
});
export type WorkPlacement = typeof WorkPlacement.Type;

export const ForkRemoteFocus = Schema.Struct({
  bindingId: BindingId,
  defaultTargetEnvironmentId: WorkTargetEnvironmentId,
  defaultRemoteProjectId: Schema.NullOr(ProjectId),
  updatedAt: IsoDateTime,
});
export type ForkRemoteFocus = typeof ForkRemoteFocus.Type;

export const HostGrantRequestStatus = Schema.Literals(["pending", "approved", "rejected"]);
export type HostGrantRequestStatus = typeof HostGrantRequestStatus.Type;

export const HostGrantRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  botId: BotId,
  environmentId: EnvironmentId,
  projectId: Schema.NullOr(ProjectId),
  workItemId: WorkItemId,
  status: HostGrantRequestStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type HostGrantRequest = typeof HostGrantRequest.Type;

export interface PlacementInput {
  readonly targetEnvironmentId?: WorkTargetEnvironmentId | undefined;
  readonly remoteProjectId?: ProjectId | null | undefined;
  readonly workspaceStrategy?: WorkWorkspaceStrategy | undefined;
  readonly forkFocus?: ForkRemoteFocus | null | undefined;
}

/**
 * An explicit target wins. A Fork focus applies only when the caller omitted a
 * target. The Fork's persona and history stay on the controller either way.
 */
export function resolveWorkPlacement(input: PlacementInput): WorkPlacement & {
  readonly source: "explicit" | "fork_focus" | "local";
} {
  if (input.targetEnvironmentId !== undefined) {
    const remote =
      input.targetEnvironmentId === LOCAL_TARGET_ENVIRONMENT
        ? null
        : (input.remoteProjectId ?? null);
    return {
      targetEnvironmentId: input.targetEnvironmentId,
      remoteProjectId: remote,
      workspaceStrategy: input.workspaceStrategy ?? "project_root",
      source: "explicit",
    };
  }
  const focus = input.forkFocus;
  if (
    focus !== undefined &&
    focus !== null &&
    focus.defaultTargetEnvironmentId !== LOCAL_TARGET_ENVIRONMENT
  ) {
    return {
      targetEnvironmentId: focus.defaultTargetEnvironmentId,
      remoteProjectId: input.remoteProjectId ?? focus.defaultRemoteProjectId,
      workspaceStrategy: input.workspaceStrategy ?? "project_root",
      source: "fork_focus",
    };
  }
  return {
    targetEnvironmentId: LOCAL_TARGET_ENVIRONMENT,
    remoteProjectId: null,
    workspaceStrategy: input.workspaceStrategy ?? "project_root",
    source: "local",
  };
}

export function isRemotePlacement(placement: Pick<WorkPlacement, "targetEnvironmentId">): boolean {
  return placement.targetEnvironmentId !== LOCAL_TARGET_ENVIRONMENT;
}

export interface HostGrantCoverage {
  readonly botId: BotId;
  readonly environmentId: string;
  readonly projectId: ProjectId | null;
  readonly capabilityCeiling: ReadonlyArray<string>;
  readonly status: "active" | "revoked";
}

/** A host-wide grant (null project) covers every project on that machine. */
export function hostGrantAllows(
  grants: ReadonlyArray<HostGrantCoverage>,
  botId: BotId,
  environmentId: string,
  projectId: ProjectId | null,
  capability: "read" | "dispatch",
): boolean {
  return grants.some(
    (grant) =>
      grant.status === "active" &&
      grant.botId === botId &&
      grant.environmentId === environmentId &&
      grant.capabilityCeiling.includes(capability) &&
      (grant.projectId === null || grant.projectId === projectId),
  );
}

export function completionWakeForInitiator(
  kind: "bot" | "automation" | "workflow_step",
): WorkCompletionWake {
  return kind === "bot" ? "origin" : "never";
}

/** Local stays visible. A remote host is listed only when this Bot holds an active grant. */
export function hostsVisibleToBot<T extends { readonly environmentId: string }>(
  profiles: ReadonlyArray<T>,
  grants: ReadonlyArray<HostGrantCoverage>,
  botId: string,
): ReadonlyArray<T> {
  return profiles.filter(
    (profile) =>
      profile.environmentId === LOCAL_TARGET_ENVIRONMENT ||
      grants.some(
        (grant) =>
          grant.botId === botId &&
          grant.environmentId === profile.environmentId &&
          grant.status === "active",
      ),
  );
}

/** A host-wide grant keeps every project. A project grant keeps only that project. */
export function visibleHostProfiles<
  T extends {
    readonly environmentId: string;
    readonly projects: ReadonlyArray<{ readonly projectId: string }>;
  },
>(
  profiles: ReadonlyArray<T>,
  grants: ReadonlyArray<HostGrantCoverage>,
  botId: string,
): ReadonlyArray<T> {
  return hostsVisibleToBot(profiles, grants, botId).map((profile) => {
    if (profile.environmentId === LOCAL_TARGET_ENVIRONMENT) return profile;
    const covering = grants.filter(
      (grant) =>
        grant.botId === botId &&
        grant.environmentId === profile.environmentId &&
        grant.status === "active",
    );
    if (covering.some((grant) => grant.projectId === null)) return profile;
    const allowed = new Set<string>(
      covering.flatMap((grant) => (grant.projectId === null ? [] : [grant.projectId])),
    );
    return {
      ...profile,
      projects: profile.projects.filter((project) => allowed.has(project.projectId)),
    };
  });
}
