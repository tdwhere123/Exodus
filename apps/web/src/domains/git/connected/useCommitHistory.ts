import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ReviewBranchCommitsResult } from "@exodus/contracts/workspace";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { reviewEnvironment } from "~/environments/workspace/sourceControl";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import type { GitBranchScope, GitHistoryTail } from "../workbench/gitWorkbenchTypes";
import { mapBranchCommitsToSummaries } from "./gitProjection";

type HistoryPage = NonNullable<ReviewBranchCommitsResult["historyPage"]>;
type Prefix = {
  commits: ReviewBranchCommitsResult["commits"];
  cursor: NonNullable<HistoryPage["nextCursor"]>;
};

interface HistoryFilter {
  scope: GitBranchScope;
  branch: string | null;
}

/** Only concatenate pages of the same graph. A missing cursor on older Hosts is not page two. */
export function readHistoryWindow(
  filter: HistoryFilter,
  first: ReviewBranchCommitsResult | null,
  prefix: Prefix | null,
  next: ReviewBranchCommitsResult | null,
) {
  const page = prefix ? next : first;
  const meta = page?.historyPage;
  const previous = prefix?.commits ?? [];
  const head = first?.historyPage;
  const wrongScope = (value: HistoryPage) =>
    value.scope !== filter.scope || (value.branch ?? null) !== filter.branch;
  const changed = Boolean(
    (head && (wrongScope(head) || head.offset !== 0)) ||
    (prefix && head && head.snapshot !== prefix.cursor.snapshot) ||
    (prefix && next && !meta) ||
    (meta &&
      (meta.changed ||
        wrongScope(meta) ||
        meta.offset !== previous.length ||
        (prefix && meta.snapshot !== prefix.cursor.snapshot))),
  );
  if (changed || !page) return { commits: previous, changed, nextCursor: null, truncated: false };
  const seen = new Set(previous.map((commit) => commit.sha));
  for (const commit of page.commits) {
    if (seen.has(commit.sha))
      return { commits: previous, changed: true, nextCursor: null, truncated: false };
    seen.add(commit.sha);
  }
  const commits = prefix ? [...previous, ...page.commits] : page.commits;
  const nextCursor = meta?.nextCursor ?? null;
  if (
    nextCursor &&
    (nextCursor.snapshot !== meta?.snapshot ||
      nextCursor.offset !== commits.length ||
      nextCursor.previousSha !== commits.at(-1)?.sha ||
      !page.commits.length)
  ) {
    return { commits: previous, changed: true, nextCursor: null, truncated: false };
  }
  return { commits, changed: false, nextCursor, truncated: page.truncated };
}

/** The workbench is keyed by Host / working copy. Only the visible prefix is retained locally;
 * both reads remain under the environment's RPC cache and refresh policy. */
export function useCommitHistory(input: {
  environmentId: EnvironmentId | null;
  cwd: string | null;
  currentBranch: string | null;
  enabled: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [filter, setFilter] = useState<HistoryFilter>({ scope: "local", branch: null });
  const [prefix, setPrefix] = useState<Prefix | null>(null);
  const { environmentId, cwd, enabled } = input;
  const history = { scope: filter.scope, ...(filter.branch ? { branch: filter.branch } : {}) };
  const first = useEnvironmentQuery(
    enabled && environmentId && cwd
      ? reviewEnvironment.branchCommits({ environmentId, input: { cwd, history } })
      : null,
    resolve,
  );
  const next = useEnvironmentQuery(
    enabled && prefix && environmentId && cwd
      ? reviewEnvironment.branchCommits({
          environmentId,
          input: { cwd, history: { ...history, cursor: prefix.cursor } },
        })
      : null,
    resolve,
  );
  const window = readHistoryWindow(filter, first.data, prefix, next.data);
  const refresh = () => {
    setPrefix(null);
    first.refresh();
  };
  const select = (value: HistoryFilter) => {
    setPrefix(null);
    setFilter(value);
  };
  let tail: GitHistoryTail | undefined;
  if (window.changed) {
    tail = { kind: "changed", onAction: refresh };
  } else if (prefix && next.error) {
    tail = { kind: "retry", onAction: next.refresh };
  } else if (prefix && next.isPending) {
    tail = { kind: "loading" };
  } else if (window.nextCursor) {
    const cursor = window.nextCursor;
    tail = { kind: "more", onAction: () => setPrefix({ commits: window.commits, cursor }) };
  }
  return {
    filter,
    select,
    refresh,
    tail,
    commits: mapBranchCommitsToSummaries(window, input.currentBranch),
    loading: first.isPending && first.data === null && !prefix,
    error: first.error
      ? gt("Unable to load commit history.")
      : window.changed && !window.commits.length
        ? gt("History changed. Reload to see the latest commits.")
        : null,
    truncated: window.truncated,
  };
}
