import { ThreadId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import {
  hasThreadLinks,
  parseThreadLinkHref,
  threadLinkCandidates,
  threadLinkRefs,
} from "@exodus/shared/threadLinks";
import * as Effect from "effect/Effect";

import { isMcpTargetVisible } from "../../../../access/policy/PolicyEngine.ts";
import { fencingLinkOrigin } from "../../../../protocol/command/linkOriginPolicy.ts";
import type * as McpInvocationContext from "../../../../protocol/command/McpInvocationContext.ts";
import type { SourceControlThreadPort } from "../../thread/SourceControlThreadPort.ts";

const delegatedTaskPrefix = "thread:delegated-task:";

const suggestedThreadId = (threadId: ThreadId) => {
  if (!threadId.startsWith(delegatedTaskPrefix)) return ThreadId.make(`mcp:${threadId}`);
  const rest = threadId.slice(delegatedTaskPrefix.length);
  if (!rest.isWellFormed()) return null;
  const encoded = encodeURIComponent(rest);
  return encoded === rest ? null : ThreadId.make(`${delegatedTaskPrefix}${encoded}`);
};

const candidateThreadIds = (threadId: ThreadId, environmentId: EnvironmentId) => {
  if (!hasThreadLinks(threadId)) {
    const suggested = suggestedThreadId(threadId);
    return suggested === null ? [] : [suggested];
  }
  const link = parseThreadLinkHref(threadId);
  const refs =
    link === null
      ? threadLinkRefs(threadId, environmentId)
      : threadLinkCandidates(link, environmentId);
  return refs.filter((ref) => ref.environmentId === environmentId).map((ref) => ref.threadId);
};

/**
 * Same miss hints as the MCP orchestrator thread lookup: suggest a readable id, never rewrite it.
 */
export const sourceControlThreadNotFound = Effect.fn("PullRequestMcpService.threadNotFound")(
  function* (
    threads: Pick<SourceControlThreadPort["Service"], "getThreadShell">,
    scope: McpInvocationContext.McpInvocationScope,
    threadId: ThreadId,
    message: string,
  ) {
    let suggested: ThreadId | null = null;
    for (const candidate of candidateThreadIds(threadId, scope.environmentId)) {
      const shell = yield* threads
        .getThreadShell(candidate, { includeInheritedItems: false })
        .pipe(Effect.orElseSucceed(() => null));
      if (
        shell !== null &&
        shell.deletedAt === null &&
        (yield* isMcpTargetVisible(scope, {
          threadId: candidate,
          projectId: shell.projectId,
        }))
      ) {
        suggested = candidate;
        break;
      }
    }
    if (suggested !== null && hasThreadLinks(threadId)) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: `\`${threadId}\` is a thread link, not a thread id. Pass \`${suggested}\` instead.`,
      });
    }
    const mcpHint = suggested === null ? "" : ` Did you mean \`${suggested}\`?`;
    const caller =
      scope.thread === undefined
        ? null
        : yield* threads
            .getThreadShell(scope.thread.threadId, { includeInheritedItems: false })
            .pipe(Effect.orElseSucceed(() => null));
    const linksHint =
      scope.linkedEnvironments === false ||
      scope.client?.linked === true ||
      fencingLinkOrigin({ scope, caller: caller ?? undefined }) !== undefined
        ? ""
        : " Thread ids belong to one environment: for a thread on a linked one, find it with `exodus_environment_links` and pass its `environmentId` to a tool that takes one.";
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: `${message}${mcpHint}${linksHint}`,
    });
  },
);
