import { selectThreadBindingIndex } from "@exodus/client-runtime/protocol/projection";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { BotId, ProjectId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { WriterLease } from "@exodus/contracts/workspace";

import type { ActiveFileWriter } from "~/domains/files/writer-status/FileWriterBanner";

import { normalizeExplorerPath } from "./fileExplorerProjection";

export interface ResolvedFileWriter {
  readonly writerId: string;
  readonly writer: ActiveFileWriter;
  readonly phase: string;
  readonly botId: BotId | null;
  readonly threadId: ThreadId;
  readonly runId: RunId;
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

export function leaseMatchesFile(
  lease: WriterLease,
  projectId: ProjectId,
  relativePath: string,
): boolean {
  if (lease.resourceKind !== "workspace_file" || lease.projectId !== projectId) return false;
  if (lease.relativePath == null) return false;
  return normalizeExplorerPath(lease.relativePath) === normalizeExplorerPath(relativePath);
}

export function leasedRelativePaths(
  leases: readonly WriterLease[] | null | undefined,
  projectId: ProjectId | null,
): ReadonlySet<string> {
  const paths = new Set<string>();
  if (!leases || projectId === null) return paths;
  for (const lease of leases) {
    if (lease.resourceKind !== "workspace_file" || lease.projectId !== projectId) continue;
    if (lease.relativePath == null) continue;
    paths.add(normalizeExplorerPath(lease.relativePath));
  }
  return paths;
}

export function resolveFileWriter(input: {
  readonly leases: readonly WriterLease[] | null | undefined;
  readonly projectId: ProjectId | null;
  readonly relativePath: string | null;
  readonly domainState: DomainProjectionState | null;
}): ResolvedFileWriter | null {
  if (input.projectId === null || input.relativePath === null || input.relativePath.length === 0) {
    return null;
  }
  const lease = input.leases?.find((candidate) =>
    leaseMatchesFile(candidate, input.projectId!, input.relativePath!),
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
    threadId: lease.threadId,
    runId: lease.runId,
  };
}
