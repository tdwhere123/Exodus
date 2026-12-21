import { trimOptionalString as trimmed } from "@exodus/source-control-core/server/pullRequestUtils";
import type {
  PullRequestCheck,
  PullRequestCheckStatus,
  PullRequestChecksState,
} from "@exodus/contracts/workspace";
import {
  dedupeChecks,
  rollupCheckStatuses,
} from "@exodus/source-control-core/server/pullRequestChecks";
import type { CheckContext } from "../gitHubPullRequestSchemas.ts";
import type { PullRequestCheckContextsResult } from "../gitHubPullRequestQueries.ts";
import { type WorkflowRunFields, type CheckFields, nodesOf, nextCursorOf } from "./fields.ts";

function toCheckStatus(raw: CheckFields): PullRequestCheckStatus {
  const status = raw.status?.trim().toUpperCase();
  if (status !== undefined && status !== "COMPLETED" && status !== "") {
    return "pending";
  }
  switch ((raw.conclusion ?? raw.state)?.trim().toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "ACTION_REQUIRED":
      return "action-required";
    case "FAILURE":
    case "ERROR":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
      return "failure";
    case "CANCELLED":
      return "cancelled";
    case "SKIPPED":
      return "skipped";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return "neutral";
  }
}

/** GitHub's sentinel for timestamps not reached yet. */
const UNSET_TIMESTAMP = "0001-01-01T00:00:00Z";

const STILL_RUNNING = "9999-12-31T23:59:59Z";

function realTimestamp(value: string | null | undefined): string | null {
  const at = trimmed(value);
  return at === null || at === UNSET_TIMESTAMP ? null : at;
}

function isNamelessCheck(raw: CheckFields): boolean {
  return trimmed(raw.name) === null && trimmed(raw.context) === null;
}

const PULL_REQUEST_EVENTS = new Set(["pull_request", "pull_request_target"]);

/**
 * Unfinished runs outrank finished runs of the same check across push/PR workflows. A newer pull
 * request run of a workflow supersedes the older one's cancelled checks, whose names can differ
 * (an unexpanded matrix). Other events can run one commit in different scopes (a branch and a
 * tag, dispatch inputs), so their runs replace nothing.
 */
function toCheckEntries(raw: ReadonlyArray<CheckFields> | null | undefined): ReadonlyArray<{
  readonly check: PullRequestCheck;
  readonly workflowName: string | null;
  readonly at: string | null;
}> {
  const lineageOf = (run: WorkflowRunFields) => `${run.workflow.id} ${run.event}`;
  const newestRunNumber = new Map<string, number>();
  const note = (key: string, runNumber: number) => {
    if (runNumber > (newestRunNumber.get(key) ?? Number.NEGATIVE_INFINITY)) {
      newestRunNumber.set(key, runNumber);
    }
  };
  for (const check of raw ?? []) {
    const run = check.workflowRun;
    if (run == null || !PULL_REQUEST_EVENTS.has(run.event)) continue;
    note(lineageOf(run), run.runNumber);
    note(`${lineageOf(run)} ${trimmed(check.name) ?? ""}`, run.runNumber);
  }
  return (raw ?? []).flatMap((check) => {
    const name = trimmed(check.name) ?? trimmed(check.context);
    if (name === null) return [];
    const status = toCheckStatus(check);
    const run = check.workflowRun;
    if (status === "cancelled" && run != null) {
      // Branch protection names required checks, so only a newer same-name check replaces one.
      const replacedBy = check.isRequired === true ? `${lineageOf(run)} ${name}` : lineageOf(run);
      if (run.runNumber < (newestRunNumber.get(replacedBy) ?? run.runNumber)) return [];
    }
    return [
      {
        check: {
          name,
          status,
          description: trimmed(check.description),
          url: trimmed(check.detailsUrl) ?? trimmed(check.targetUrl),
          ...(typeof check.isRequired === "boolean" ? { required: check.isRequired } : {}),
        },
        workflowName: trimmed(check.workflowName),
        at:
          status === "pending"
            ? STILL_RUNNING
            : (realTimestamp(check.completedAt) ?? realTimestamp(check.startedAt)),
      },
    ];
  });
}

export function rollupChecksState(
  raw: ReadonlyArray<CheckFields> | null | undefined,
): PullRequestChecksState | null {
  return rollupCheckStatuses([
    ...toChecks(raw).map((check) => check.status),
    ...(raw ?? []).filter(isNamelessCheck).map((check) => toCheckStatus(check)),
  ]);
}

export function toChecks(
  raw: ReadonlyArray<CheckFields> | null | undefined,
): ReadonlyArray<PullRequestCheck> {
  return dedupeChecks(toCheckEntries(raw));
}

export type GitHubCheckContext = CheckFields;

export function toCheckContexts(
  nodes: ReadonlyArray<CheckContext>,
): ReadonlyArray<GitHubCheckContext> {
  return nodes.flatMap((check): ReadonlyArray<GitHubCheckContext> =>
    check.__typename === "CheckRun"
      ? [
          {
            ...check,
            workflowName: check.checkSuite.workflowRun?.workflow.name ?? null,
            workflowRun: check.checkSuite.workflowRun,
          },
        ]
      : check.__typename === "StatusContext"
        ? [check]
        : [],
  );
}

export function toPullRequestCheckContextsPage(result: PullRequestCheckContextsResult): {
  readonly headSha: string;
  readonly contexts: ReadonlyArray<GitHubCheckContext>;
  readonly nextCursor: string | null;
} | null {
  const pr = result.repository?.pullRequest;
  if (pr == null) return null;
  const contexts = nodesOf(pr.commits)[0]?.commit.statusCheckRollup?.contexts;
  return {
    headSha: pr.headRefOid,
    contexts: toCheckContexts(nodesOf(contexts)),
    nextCursor: nextCursorOf(contexts?.pageInfo),
  };
}

export function pullRequestChecksFromContexts(contexts: ReadonlyArray<GitHubCheckContext>): {
  readonly checks: ReadonlyArray<PullRequestCheck>;
  readonly checksState: PullRequestChecksState | null;
} {
  return { checks: toChecks(contexts), checksState: rollupChecksState(contexts) };
}
