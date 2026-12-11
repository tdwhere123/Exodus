import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import {
  resolvePullRequestAuthorFilter,
  type PullRequestAction,
  type PullRequestInvolvement,
  type PullRequestLabel,
  type PullRequestListFilters,
  type PullRequestListState,
  type PullRequestMergeMethod,
  type PullRequestReferenceCandidate,
  type PullRequestReferenceSigil,
  type PullRequestReviewCommentDraft,
  type PullRequestReviewPosition,
} from "@exodus/contracts/workspace";
import { quoteGitPatchPath } from "@exodus/shared/gitPatchPath";

import { LIST_ITEM_GRAPHQL_FIELDS } from "./gitLabMergeRequestListGraphQl.ts";

export function projectPath(repository: string): string {
  return encodeURIComponent(repository.trim());
}

export function gitLabReviewPositionLines(
  position: PullRequestReviewPosition,
):
  | { readonly new_line: number }
  | { readonly old_line: number }
  | { readonly old_line: number; readonly new_line: number } {
  switch (position.kind) {
    case "added":
      return { new_line: position.newLine };
    case "deleted":
      return { old_line: position.oldLine };
    case "context":
      return { old_line: position.oldLine, new_line: position.newLine };
  }
}

export function gitLabDiffHeader(oldPath: string, newPath: string): string {
  return `diff --git ${quoteGitPatchPath(`a/${oldPath}`)} ${quoteGitPatchPath(`b/${newPath}`)}\n`;
}

/**
 * The old and new line counters GitLab's diff parser holds at a changed line. An added line
 * keeps the old counter where it stands, and a removed line the new one, so neither side of a
 * changed line's `line_code` is known without walking its hunk.
 */
function gitLabLineCounters(
  patch: string,
  header: string,
  position: PullRequestReviewPosition,
): { readonly old: number; readonly new: number } | undefined {
  if (position.kind === "context") return { old: position.oldLine, new: position.newLine };
  const start = `\n${patch}`.indexOf(`\n${header}`);
  if (start === -1) return undefined;
  const end = patch.indexOf("\ndiff --git ", start + header.length - 1);
  const section = patch.slice(start, end === -1 ? undefined : end);
  const firstHunk = section.indexOf("\n@@ ");
  if (firstHunk === -1) return undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const line of section.slice(firstHunk + 1).split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
    } else if (line.startsWith("+")) {
      if (position.kind === "added" && newLine === position.newLine) {
        return { old: oldLine, new: newLine };
      }
      newLine += 1;
    } else if (line.startsWith("-")) {
      if (position.kind === "deleted" && oldLine === position.oldLine) {
        return { old: oldLine, new: newLine };
      }
      oldLine += 1;
    } else if (line.startsWith(" ")) {
      oldLine += 1;
      newLine += 1;
    }
  }
  return undefined;
}

/**
 * One end of a ranged comment. GitLab labels the range from `old_line`/`new_line` and `type`,
 * the way its own UI sends them (`type` is null on a context line), and finds the lines to
 * highlight by `line_code`, which needs both counters from the diff.
 */
function gitLabLineRangeEnd(
  fileHash: string,
  position: PullRequestReviewPosition,
  counters: { readonly old: number; readonly new: number } | undefined,
) {
  const lines = gitLabReviewPositionLines(position);
  const oldLine = counters?.old ?? ("old_line" in lines ? lines.old_line : 0);
  const newLine = counters?.new ?? ("new_line" in lines ? lines.new_line : 0);
  return {
    line_code: `${fileHash}_${oldLine}_${newLine}`,
    type: position.kind === "added" ? "new" : position.kind === "deleted" ? "old" : null,
    ...lines,
  };
}

export const gitLabLineRange = Effect.fn("GitLabPullRequestCli.lineRange")(function* (
  patch: string,
  comment: PullRequestReviewCommentDraft,
) {
  const start = comment.startPosition;
  if (start === undefined) return {};
  const digest = yield* Digest.Digest;
  const fileHash = yield* digest.digestHex(Digest.sha1, new TextEncoder().encode(comment.path));
  const header = gitLabDiffHeader(comment.oldPath ?? comment.path, comment.path);
  const first = gitLabLineRangeEnd(fileHash, start, gitLabLineCounters(patch, header, start));
  const last = gitLabLineRangeEnd(
    fileHash,
    comment.position,
    gitLabLineCounters(patch, header, comment.position),
  );
  return first.line_code === last.line_code ? {} : { line_range: { start: first, end: last } };
}, Effect.provide(Digest.layerWebCrypto));

export function stateParam(state: PullRequestListState): string {
  return state === "open" ? "opened" : state;
}

export function involvementParams(input: {
  readonly involvement: PullRequestInvolvement;
  readonly viewer: string;
}): ReadonlyArray<readonly [string, string]> {
  switch (input.involvement) {
    case "authored":
      return [["author_username", input.viewer]];
    case "reviewing":
      return [["reviewer_username", input.viewer]];
    case "all":
      return [];
  }
}

/**
 * GitLab's `labels` asks for every label it names, so only groups of one go to it; a group of
 * alternatives is left for the service to narrow. A comma would split a name in two, and `None`
 * and `Any` mean "unlabeled" and "labeled" to GitLab rather than labels of those names.
 * Review filters go only where GitLab returns every row the service's exact filter keeps.
 */
function listableLabels(filters: PullRequestListFilters) {
  const listable = (names: ReadonlyArray<string>) =>
    names.filter((name) => !name.includes(",") && !/^(?:none|any)$/iu.test(name.trim()));
  return {
    required: listable(
      (filters.labels ?? []).flatMap((group) => (group.length === 1 ? group : [])),
    ),
    excluded: listable(filters.excludedLabels ?? []),
  };
}

export function filterParams(input: {
  readonly filters?: PullRequestListFilters | undefined;
  readonly involvement: PullRequestInvolvement;
  readonly viewer: string;
}): ReadonlyArray<readonly [string, string]> {
  const filters = input.filters;
  if (filters === undefined) return [];
  const { required, excluded } = listableLabels(filters);
  return [
    ...(required.length === 0 ? [] : [["labels", required.join(",")] as const]),
    ...(excluded.length === 0 ? [] : [["not[labels]", excluded.join(",")] as const]),
    ...(filters.author === undefined || input.involvement === "authored"
      ? []
      : [
          [
            "author_username",
            resolvePullRequestAuthorFilter(filters.author, input.viewer),
          ] as const,
        ]),
    ...(filters.draft === undefined
      ? []
      : [["wip", filters.draft === "only" ? "yes" : "no"] as const]),
    ...(filters.review === "approved"
      ? [["approved_by_usernames[]", "Any"] as const]
      : filters.review === "none"
        ? [["approved_by_ids[]", "None"] as const]
        : []),
  ];
}

/**
 * The GraphQL list takes the REST filters and narrows two review filters exactly: `approvedBy`
 * Any for approved, and reviewer states for changes requested. Only arguments in use are
 * declared, since GraphQL rejects a declared variable the query never reads.
 */
export function graphqlListQuery(input: {
  readonly repository: string;
  readonly state: PullRequestListState;
  readonly involvement: PullRequestInvolvement;
  readonly viewer: string;
  readonly query?: string | undefined;
  readonly filters?: PullRequestListFilters | undefined;
  readonly first: number;
  readonly after: string | undefined;
}): { readonly query: string; readonly variables: Record<string, unknown> } {
  const filters = input.filters ?? {};
  const { required, excluded } = listableLabels(filters);
  const search = input.query?.trim() ?? "";
  const author =
    input.involvement === "authored"
      ? input.viewer
      : filters.author === undefined
        ? undefined
        : resolvePullRequestAuthorFilter(filters.author, input.viewer);
  const args: ReadonlyArray<readonly [name: string, type: string, value: unknown]> = [
    ["state", "MergeRequestState", stateParam(input.state)],
    ...(author === undefined ? [] : [["authorUsername", "String", author] as const]),
    ...(input.involvement === "reviewing"
      ? [["reviewerUsername", "String", input.viewer] as const]
      : []),
    ...(search.length === 0 ? [] : [["search", "String", search] as const]),
    ...(required.length === 0 ? [] : [["labels", "[String!]", required] as const]),
    ...(filters.draft === undefined
      ? []
      : [["draft", "Boolean", filters.draft === "only"] as const]),
    ...(filters.review === "approved" ? [["approvedBy", "[String!]", ["Any"]] as const] : []),
    // Beside `reviewerUsername`, GitLab matches review states on that reviewer alone.
    ...(filters.review === "changes-requested" && input.involvement !== "reviewing"
      ? [["reviewStates", "[MergeRequestReviewState!]", ["REQUESTED_CHANGES"]] as const]
      : []),
  ];
  const declarations = [
    "$fullPath: ID!",
    "$first: Int!",
    "$after: String",
    ...args.map(([name, type]) => `$${name}: ${type}`),
    ...(excluded.length === 0 ? [] : ["$notLabels: [String!]"]),
  ];
  const usages = [
    "sort: UPDATED_DESC",
    "first: $first",
    "after: $after",
    ...args.map(([name]) => `${name}: $${name}`),
    ...(excluded.length === 0 ? [] : ["not: { labels: $notLabels }"]),
  ];
  return {
    query: `query(${declarations.join(", ")}) {
  metadata { enterprise }
  project(fullPath: $fullPath) {
    mergeRequests(${usages.join(", ")}) {
      pageInfo { hasNextPage endCursor }
      nodes { ${LIST_ITEM_GRAPHQL_FIELDS} }
    }
  }
}`,
    variables: {
      fullPath: input.repository.trim(),
      first: input.first,
      after: input.after ?? null,
      ...Object.fromEntries(args.map(([name, , value]) => [name, value])),
      ...(excluded.length === 0 ? {} : { notLabels: excluded }),
    },
  };
}

/** The list cursor carries GitLab's own position only when it fits the cursor's alphabet. */
export const RESUME_AFTER_PATTERN = /^[\w.:~+-]{1,128}$/u;

export function diffCursorPage(cursor: string): number | null {
  return /^[1-9][0-9]{0,6}$/.test(cursor) ? Number(cursor) : null;
}

export function searchParams(search: string | undefined): ReadonlyArray<readonly [string, string]> {
  const trimmed = search?.trim() ?? "";
  return trimmed.length === 0 ? [] : [["search", trimmed]];
}

// GitLab's user, issue and merge request searches answer nothing under three characters, so
// shorter text reads the unsearched page, which the server narrows.
export function hostSearchParams(
  search: string | undefined,
): ReadonlyArray<readonly [string, string]> {
  return (search?.trim().length ?? 0) >= 3 ? searchParams(search) : [];
}

export const REFERENCE_PAGE_SIZE = 20;

/**
 * Recently updated issues and merge requests, by title for text. Issue and MR search cannot match
 * a number, so a numeric query also asks for that iid of each.
 */
export function referenceSearches(
  search: string | undefined,
  sigil?: PullRequestReferenceSigil | undefined,
): ReadonlyArray<{
  readonly kind: PullRequestReferenceCandidate["kind"];
  readonly params: ReadonlyArray<readonly [string, string]>;
}> {
  const text = search?.trim() ?? "";
  const numeric = /^\d+$/.test(text);
  const recent: ReadonlyArray<readonly [string, string]> = [
    ["order_by", "updated_at"],
    ["sort", "desc"],
    ...(numeric || hostSearchParams(text).length === 0
      ? []
      : ([...hostSearchParams(text), ["in", "title"]] as const)),
  ];
  const kinds =
    sigil === "#"
      ? (["issue"] as const)
      : sigil === "!"
        ? (["change-request"] as const)
        : (["issue", "change-request"] as const);
  return [
    ...(numeric ? kinds.map((kind) => ({ kind, params: [["iids[]", text]] as const })) : []),
    ...kinds.map((kind) => ({ kind, params: recent })),
  ];
}

export function mergeReferencePages(
  pages: ReadonlyArray<{
    readonly items: ReadonlyArray<PullRequestReferenceCandidate>;
    readonly rawCount: number;
  }>,
) {
  return {
    items: pages.flatMap((page) => page.items),
    truncated: pages.some((page) => page.rawCount >= REFERENCE_PAGE_SIZE),
  };
}

export function query(params: ReadonlyArray<readonly [string, string]>): string {
  return params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
}

/** REST names every label; GraphQL's `labels(first: 100)` only colours the ones on its page. */
export function colourLabels(
  rest: ReadonlyArray<PullRequestLabel>,
  graphql: ReadonlyArray<PullRequestLabel> | null,
): ReadonlyArray<PullRequestLabel> {
  if (graphql === null) return rest;
  const byName = new Map(graphql.map((label) => [label.name, label]));
  return rest.map((label) => byName.get(label.name) ?? label);
}

export function actionArgs(
  action: PullRequestAction,
  mergeMethod: PullRequestMergeMethod | undefined,
): ReadonlyArray<string> {
  switch (action) {
    case "merge":
      return [
        "merge",
        // glab defaults to auto-merge during a running pipeline.
        "--auto-merge=false",
        "--yes",
        ...(mergeMethod === "squash" ? ["--squash"] : []),
      ];
    case "enable-auto-merge":
      return [
        "merge",
        "--auto-merge=true",
        "--yes",
        ...(mergeMethod === "squash" ? ["--squash"] : []),
      ];
    case "disable-auto-merge":
      return [];
    case "ready":
      return ["update", "--ready"];
    case "draft":
      return ["update", "--draft"];
    case "close":
      return ["close"];
    case "update-branch":
      return ["rebase"];
    case "reopen":
      return ["reopen"];
    case "revert":
      return [];
    case "approve-workflows":
    case "delete-branch":
      throw new Error(`GitLab merge request action ${action} is unsupported`);
  }
}
