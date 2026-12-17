import {
  makeCreateObservationSubscriptionEnvelope,
  makePauseObservationSubscriptionEnvelope,
  makeResumeObservationSubscriptionEnvelope,
  makeUpdateObservationSubscriptionEnvelope,
} from "@exodus/client-runtime/observation";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import {
  ObservationSourceKind,
  ObservationSubscription,
  type WorkspaceFileWatchPreviewRequest,
  type WorkspaceFileWatchPreviewResponse,
  type WorkspaceFileWatchStatusResponse,
} from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ObservationSubscriptionId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { WorkspaceFolder } from "@exodus/contracts/workspace";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { readDiskCapacity } from "~/domains/environment/resources/hostCapacity";

import {
  classifyAutomationCommandResult,
  makeAutomationRequestId,
} from "../connected/automationCommands";
import {
  buildWorkspaceFileIdentity,
  draftFromSubscription,
  emptySubscriptionSourceDraft,
  WORKSPACE_FILES_SOURCE_KIND,
} from "../sources/subscriptionSourceConfig";

export interface ManagedWatchProject {
  readonly id: ProjectId;
  readonly title: string;
}

export interface WorkspaceWatchPorts {
  readonly listFolders: (
    projectId: ProjectId,
    signal: AbortSignal,
  ) => Promise<readonly WorkspaceFolder[]>;
  readonly preview: (
    input: WorkspaceFileWatchPreviewRequest,
    signal: AbortSignal,
  ) => Promise<WorkspaceFileWatchPreviewResponse>;
  readonly status: (
    subscriptionId: ObservationSubscriptionId,
    signal: AbortSignal,
  ) => Promise<WorkspaceFileWatchStatusResponse>;
  readonly dispatch: (input: CommandEnvelope) => Promise<unknown>;
}

export interface LocalWatchDraft {
  readonly project: string;
  readonly directory: string;
  readonly includeGlobs: string;
  readonly excludeGlobs: string;
  readonly respectGitignore: boolean;
}

export function isWorkspaceWatch(sub: ObservationSubscription): boolean {
  return (
    sub.sourceKind === WORKSPACE_FILES_SOURCE_KIND &&
    sub.status !== "deleted" &&
    sub.status !== "revoked"
  );
}

export function workspaceWatchDraft(subscription: ObservationSubscription | null): LocalWatchDraft {
  const stored = draftFromSubscription(subscription);
  return {
    project: subscription?.projectId ?? stored.watchProjectId,
    directory: stored.directory,
    includeGlobs: stored.includeGlobs,
    excludeGlobs: stored.excludeGlobs,
    respectGitignore: stored.respectGitignore,
  };
}

/** Discovered Git folders are visible in Files, but are not editor-managed watch targets. */
export function selectableWatchFolders(entries: readonly WorkspaceFolder[]) {
  return entries.filter((entry) => entry.discovered !== true && entry.state !== "missing");
}

export function safeRelativeSample(path: string): string | null {
  const sample = path.trim();
  if (
    !sample ||
    sample.length > 1024 ||
    /^[/\\]|^[A-Za-z]:/.test(sample) ||
    /[\\\u0000-\u001f]/u.test(sample) ||
    sample.split("/").some((segment) => !segment || segment === "." || segment === "..")
  )
    return null;
  return sample;
}

export function compileLocalWatchDraft(
  draft: LocalWatchDraft,
  projects: readonly ManagedWatchProject[],
  folders: readonly WorkspaceFolder[],
) {
  const project = projects.find((entry) => entry.id === draft.project);
  if (
    !project ||
    (draft.directory !== "" &&
      !selectableWatchFolders(folders).some(({ path }) => path === draft.directory))
  )
    return null;

  const prepared = buildWorkspaceFileIdentity({
    ownerKind: "project",
    subscriptionProjectId: project.id,
    draft: { ...emptySubscriptionSourceDraft(), ...draft },
  });
  return prepared.ok
    ? {
        ...prepared,
        projectId: project.id,
        config: {
          ...prepared.config,
          projectId: project.id,
        } satisfies WorkspaceFileWatchPreviewRequest["config"],
      }
    : prepared;
}

export function makeLocalWatchSave(
  compiled: Extract<NonNullable<ReturnType<typeof compileLocalWatchDraft>>, { ok: true }>,
  current: ObservationSubscription | null,
): CommandEnvelope | null {
  const requestId = makeAutomationRequestId();
  if (current) {
    if (
      !isWorkspaceWatch(current) ||
      current.ownerKind !== "project" ||
      current.projectId !== compiled.projectId
    )
      return null;
    return makeUpdateObservationSubscriptionEnvelope({
      requestId,
      expectedVersion: current.version,
      subscriptionId: current.subscriptionId,
      ...compiled.identity,
    });
  }
  return makeCreateObservationSubscriptionEnvelope({
    requestId,
    sourceKind: ObservationSourceKind.make(WORKSPACE_FILES_SOURCE_KIND),
    projectId: compiled.projectId,
    ownerId: compiled.projectId,
    ownerKind: "project",
    ...compiled.identity,
  });
}

export function makeLocalWatchPauseChange(subscription: ObservationSubscription, paused: boolean) {
  const input = {
    requestId: makeAutomationRequestId(),
    subscriptionId: subscription.subscriptionId,
    expectedVersion: subscription.version,
  };
  return paused
    ? makePauseObservationSubscriptionEnvelope(input)
    : makeResumeObservationSubscriptionEnvelope(input);
}

const isObservationSubscription = Schema.is(ObservationSubscription);

export async function confirmLocalWatchSave(ports: WorkspaceWatchPorts, envelope: CommandEnvelope) {
  try {
    const outcome = classifyAutomationCommandResult(await ports.dispatch(envelope));
    if (outcome.kind !== "accepted") return { error: outcome.message } as const;
    const value = outcome.value;
    if (
      outcome.receipt.command === envelope.command &&
      outcome.receipt.requestId === envelope.requestId &&
      typeof value === "object" &&
      value !== null &&
      "subscription" in value &&
      isObservationSubscription(value.subscription) &&
      isWorkspaceWatch(value.subscription)
    )
      return { subscription: value.subscription } as const;
  } catch {
    // A rejected transport must not look like a confirmed write or an installed watcher.
  }
  return { unconfirmed: true } as const;
}

export const PREVIEW_LABELS = {
  matches: msg("This file matches the current filters."),
  ignored: msg("Git ignore rules exclude this file."),
  excluded: msg("An exclusion rule filters out this file."),
  not_included: msg("No inclusion rule matches this file."),
  path_unavailable: msg("The file is missing or cannot be checked."),
  directory_unavailable: msg("The directory cannot be reached on this Host."),
  not_authorized: msg("This connection cannot verify the selected workspace."),
  policy_unavailable: msg("The Host could not verify the file policy."),
} satisfies Record<WorkspaceFileWatchPreviewResponse["verdict"], ReturnType<typeof msg>>;

export const WATCH_FAILURE_LABELS = {
  invalid_config: msg("The saved configuration is invalid."),
  directory_unavailable: msg("The directory cannot be reached on this Host."),
  not_authorized: msg("This connection cannot verify the selected workspace."),
  watch_unavailable: msg("The Host has no active file watcher for this folder."),
  baseline_failed: msg("The Host could not read a baseline for this folder."),
} satisfies Record<
  NonNullable<WorkspaceFileWatchStatusResponse["failure"]>,
  ReturnType<typeof msg>
>;

export function hostWatchSample(sample: HostResourcesSnapshot | null) {
  if (!sample || sample.freshness.status === "unknown") return null;
  return {
    sampledAt: sample.sampledAt,
    disk: readDiskCapacity(sample),
    scope: sample.measurementScope.containment,
    stale: sample.freshness.status === "stale",
    total:
      sample.provenance.totalMemoryBytes !== "unknown" && sample.totalMemoryBytes > 0
        ? sample.totalMemoryBytes
        : null,
    available:
      sample.provenance.availableMemoryBytes === "unknown" ? null : sample.availableMemoryBytes,
    cpu: sample.provenance.cpuUtilization === "unknown" ? null : sample.cpuUtilization,
  };
}
