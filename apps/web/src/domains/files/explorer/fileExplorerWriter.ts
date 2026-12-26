import { selectThreadBindingIndex } from "@exodus/client-runtime/protocol/projection";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { normalizeProjectPathForComparison } from "@exodus/shared/path";
import type { WriterLease, WriterTakeoverInput } from "@exodus/contracts/workspace";

import type { ActiveFileWriter } from "~/domains/files/writer-status/FileWriterBanner";

import { normalizeExplorerPath } from "./fileExplorerProjection";

export interface ResolvedFileWriter {
  readonly writerId: string;
  readonly writer: ActiveFileWriter;
  readonly phase: string;
  readonly botId: BotId | null;
  readonly expectedWriter: WriterTakeoverInput["expectedWriter"];
}

function bindingIndex(state: DomainProjectionState | null | undefined) {
  if (
    state == null ||
    state.bindings == null ||
    state.bots == null ||
    state.workItems == null ||
    state.workAttempts == null ||
    state.conversations == null
  ) {
    return null;
  }
  return selectThreadBindingIndex(state);
}

function leaseMatchesFile(
  lease: WriterLease,
  projectId: ProjectId,
  relativePath: string,
  workspaceCwd: string,
): boolean {
  if (lease.resourceKind !== "workspace_file" || lease.projectId !== projectId) return false;
  if (lease.relativePath == null || !workspaceMatches(lease, workspaceCwd)) return false;
  return normalizeExplorerPath(lease.relativePath) === normalizeExplorerPath(relativePath);
}

function workspaceMatches(lease: WriterLease, cwd: string): boolean {
  return (
    cwd.length > 0 &&
    lease.workspaceCwd !== undefined &&
    normalizeProjectPathForComparison(lease.workspaceCwd) === normalizeProjectPathForComparison(cwd)
  );
}

export function leasedRelativePaths(
  leases: readonly WriterLease[] | null | undefined,
  projectId: ProjectId | null,
  workspaceCwd: string,
): ReadonlySet<string> {
  const paths = new Set<string>();
  if (!leases || projectId === null) return paths;
  for (const lease of leases) {
    if (lease.resourceKind !== "workspace_file" || lease.projectId !== projectId) continue;
    if (lease.relativePath == null || !workspaceMatches(lease, workspaceCwd)) continue;
    paths.add(normalizeExplorerPath(lease.relativePath));
  }
  return paths;
}

export function resolveFileWriter(input: {
  readonly leases: readonly WriterLease[] | null | undefined;
  readonly projectId: ProjectId | null;
  readonly relativePath: string | null;
  readonly workspaceCwd: string;
  readonly domainState: DomainProjectionState | null;
}): ResolvedFileWriter | null {
  if (input.projectId === null || input.relativePath === null || input.relativePath.length === 0) {
    return null;
  }
  const lease = input.leases?.find((candidate) =>
    leaseMatchesFile(candidate, input.projectId!, input.relativePath!, input.workspaceCwd),
  );
  if (!lease || lease.relativePath == null) return null;

  const context = bindingIndex(input.domainState)?.get(lease.threadId);
  const bot = context ? input.domainState?.bots[context.botId] : undefined;
  const workItem =
    context?.workItemId != null ? input.domainState?.workItems[context.workItemId] : undefined;
  const worker = context?.bindingKind === "ephemeral_worker" || workItem !== undefined;
  const writer: ActiveFileWriter = worker
    ? {
        kind: "worker",
        name: workItem?.title ?? bot?.name ?? "Worker",
        ...(bot ? { responsibleBotName: bot.name } : {}),
        ...(bot?.avatar ? { responsibleBotPortraitSrc: bot.avatar } : {}),
      }
    : {
        kind: "bot",
        name: bot?.name ?? "Assistant",
        ...(bot?.avatar ? { portraitSrc: bot.avatar } : {}),
      };

  return {
    writerId: `lease:${input.projectId}:${normalizeExplorerPath(lease.relativePath)}:${lease.runId}:${lease.attemptId}`,
    writer,
    phase: lease.phase,
    botId: context?.botId ?? null,
    expectedWriter: {
      threadId: lease.threadId,
      runId: lease.runId,
      attemptId: lease.attemptId,
    },
  };
}
