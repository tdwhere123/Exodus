import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type {
  PullRequestSummary,
  ThreadPullRequestKey,
  ThreadPullRequestLink,
  ThreadPullRequestSnapshot,
} from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";

import type { ExecutionAppThread } from "@exodus/contracts/execution";

import { sourceControlDefinitions } from "../../forge/sourceControlDefinitions.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "../../forge/threadPullRequests.ts";
import type { SnapshotFields } from "../observation/PullRequestSnapshotEquality.ts";

export type PullRequestThreadRecord = Pick<
  ExecutionAppThread,
  "id" | "projectId" | "lineage" | "settledOverride" | "settledAt" | "pullRequests"
>;

export const ACTIVE_SYNC_INTERVAL_MS = 60 * 1_000;
export const SLOW_SYNC_INTERVAL_MS = 15 * 60 * 1_000;
export const QUIET_AFTER_MS = 30 * 60 * 1_000;
export const QUIET_SYNC_INTERVAL_MS = 5 * 60 * 1_000;
const CLOSED_FINAL_AFTER_MS = 24 * 60 * 60 * 1_000;
export const FAILED_READ_BACKOFF_MS = 60 * 1_000;

export const MAX_SYNC_GROUPS = 4_096;
export const MAX_PAUSED_SCOPES = 512;
export const MAX_PENDING_REQUESTS = 1_024;
export const MAX_CLOSE_COMMAND_THREADS = 1_024;
export const MAX_CLOSE_COMMANDS_PER_THREAD = 64;

const COMMAND_START =
  "(?:^|[;&|({`\\n]|\\b(?:do|then|else)\\s)\\s*(?:(?:\\w+=\\S*|env|time|nohup|timeout\\s+\\S+)\\s+)*";
const CREATE_COMMANDS = sourceControlDefinitions.definitions.flatMap(
  ({ kind, changeRequestCreateCommand: command }) =>
    command === undefined
      ? []
      : [
          {
            kind,
            command,
            run: new RegExp(`${COMMAND_START}${command.source}(?=$|[\\s;&|)])`, "gu"),
          },
        ],
);
const createCommandCount = (code: string) =>
  CREATE_COMMANDS.reduce((count, { run }) => count + [...code.matchAll(run)].length, 0);

// Shell runners invoke scripts as `/bin/zsh -lc <script>`, quoting pieces such as `"a "'`b`'" c"`.
const SHELL_WRAPPER = /^\s*(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+(?=["'])([\s\S]*)$/u;
const SHELL_WORD_PIECE = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])|(\S)/gu;
const HEREDOC_BODY =
  /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n(?:(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)|[\s\S]*$)/gu;
const QUOTED_OR_COMMENT = /'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;&|(])#[^\n]*/gmu;
const COMMAND_SEPARATOR = /&&|\|\||[;|\n]/u;
const LISTS_CHANGE_REQUESTS =
  /\b(?:gh\s+(?:pr\s+(?:list|status)|search\s+prs|api)|glab\s+(?:mr\s+list|api))\b/u;
const URL_LINE = /^[ \t]*(https?:\/\/\S+)[ \t]*$/gmu;

function shellScript(input: string): string {
  const [, wrapped] = SHELL_WRAPPER.exec(input) ?? [];
  return wrapped === undefined
    ? input
    : Array.from(
        wrapped.matchAll(SHELL_WORD_PIECE),
        ([, double, single, escaped, bare]) =>
          double?.replace(/\\(["\\$`])/gu, "$1") ?? single ?? escaped ?? bare,
      ).join("");
}

function shellSegments(script: string): ReadonlyArray<string> {
  const segments: Array<string> = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < script.length; index++) {
    const char = script[index] ?? "";
    if (quote !== null) {
      current += char;
      if (char === "\\" && quote === '"') current += script[++index] ?? "";
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    if (char === "\\") {
      current += char + (script[++index] ?? "");
      continue;
    }
    const pair = script.slice(index, index + 2);
    if (pair === "&&" || pair === "||" || char === ";" || char === "|" || char === "\n") {
      segments.push(current);
      current = "";
      if (pair === "&&" || pair === "||") index++;
      continue;
    }
    current += char;
  }
  segments.push(current);
  return segments;
}

const shellCode = (script: string) =>
  script.replace(HEREDOC_BODY, "<<").replace(QUOTED_OR_COMMENT, "''");

/** Change requests opened by a shell command line and printed on their own output lines. */
export function changeRequestsCreatedBy(
  input: string,
  output: string,
): ReadonlyArray<ThreadPullRequestKey & { readonly url: string }> {
  const script = shellScript(input);
  const code = shellCode(script);
  const creates = createCommandCount(code);
  if (creates === 0) return [];
  const otherCommands = code
    .split(COMMAND_SEPARATOR)
    .filter((part) => createCommandCount(part) === 0)
    .join("\n");
  if (LISTS_CHANGE_REQUESTS.test(otherCommands)) return [];
  const otherScript = shellSegments(script)
    .filter((segment) => createCommandCount(shellCode(segment)) === 0)
    .join("\n");
  const creators = new Set(
    CREATE_COMMANDS.filter(({ run }) => code.match(run) !== null).map(({ kind }) => kind),
  );
  const created = new Map<string, ThreadPullRequestKey & { readonly url: string }>();
  for (const [, url = ""] of output.matchAll(URL_LINE)) {
    const parsed = sourceControlDefinitions.parseChangeRequestUrl(url);
    if (parsed === null || !creators.has(parsed.definition.kind)) continue;
    const { link } = parsed;
    const named = new RegExp(`(?:^|(?<=[\\s#/=("']))${link.number}(?=$|[\\s);&|/"'])`, "u");
    if (named.test(otherScript)) continue;
    const key = normalizeThreadPullRequestKey(link);
    created.set(threadPullRequestKeyOf(key), { ...key, url });
  }
  return created.size > creates ? [] : [...created.values()];
}

export interface PullRequestLinkEntry {
  readonly thread: Omit<PullRequestThreadRecord, "projectId"> & { readonly projectId: ProjectId };
  readonly link: ThreadPullRequestLink;
}

export const pullRequestReferenceOf = ({ thread, link }: PullRequestLinkEntry) => ({
  projectId: thread.projectId,
  host: normalizeThreadPullRequestKey(link).host,
  repository: link.repository,
  number: link.number,
});

export const pullRequestPauseKeyOf = (entry: PullRequestLinkEntry) => {
  const { projectId, host } = pullRequestReferenceOf(entry);
  return `${projectId}\0${host}`;
};

export function siblingChangeRequestUrl(url: string, number: number): string | null {
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const parsed = sourceControlDefinitions.parseChangeRequestUrl(url);
  if (parsed === null) return null;
  const { definition, link } = parsed;
  return definition.changeRequestUrl({
    host: link.host,
    repository: link.repository,
    number,
    webUrl: link.repositoryUrl,
  });
}

export function pullRequestSkipReason(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
}

export function isUnsettledThread(thread: PullRequestThreadRecord): boolean {
  return thread.settledOverride !== "settled" && thread.settledAt === null;
}

function isFinalPullRequestEntry(
  {
    link: { snapshot },
  }: { readonly link: { readonly snapshot: SnapshotFields | ThreadPullRequestSnapshot | null } },
  nowMs: number,
): boolean {
  return snapshot?.state === "merged"
    ? snapshot.mergedAt != null
    : snapshot?.state === "closed" &&
        nowMs - Date.parse(snapshot.closedAt ?? "") >= CLOSED_FINAL_AFTER_MS;
}

export interface PullRequestSyncCadenceState {
  readonly nowMs: number;
  readonly groups: ReadonlyMap<string, ReadonlyArray<PullRequestLinkEntry>>;
  readonly syncedSnapshots?: ReadonlyMap<string, SnapshotFields>;
  readonly lastSyncedAt: ReadonlyMap<string, number>;
  readonly requested: ReadonlySet<string>;
  readonly pendingRequests: ReadonlySet<string>;
  readonly retryStacks: ReadonlySet<string>;
  readonly missing: ReadonlySet<string>;
  readonly failedReads: ReadonlyMap<
    string,
    { readonly retryAtMs: number; readonly backoffMs: number }
  >;
  readonly pausedUntil: ReadonlyMap<string, number>;
}

export function isPullRequestGroupDue(
  key: string,
  entries: ReadonlyArray<PullRequestLinkEntry>,
  state: Pick<
    PullRequestSyncCadenceState,
    "nowMs" | "lastSyncedAt" | "requested" | "retryStacks" | "missing" | "failedReads"
  >,
): boolean {
  if ((state.failedReads.get(key)?.retryAtMs ?? 0) > state.nowMs) return false;
  if (state.requested.has(key)) return true;
  const active = entries.filter((entry) => isUnsettledThread(entry.thread));
  if (active.length === 0) return false;
  const last = state.lastSyncedAt.get(key);
  const sinceLastMs = last === undefined ? Number.POSITIVE_INFINITY : state.nowMs - last;
  if (state.missing.has(key)) return sinceLastMs >= SLOW_SYNC_INTERVAL_MS;
  if (state.retryStacks.has(key) || active.some((entry) => entry.link.snapshot === null)) {
    return true;
  }
  if (active.every((entry) => isFinalPullRequestEntry(entry, state.nowMs))) return false;
  const open = active.filter((entry) => entry.link.snapshot?.state === "open");
  if (open.length > 0) {
    const quiet = open.every((entry) => {
      const updatedAt = entry.link.snapshot?.updatedAt;
      return updatedAt != null && state.nowMs - Date.parse(updatedAt) >= QUIET_AFTER_MS;
    });
    return !quiet || sinceLastMs >= QUIET_SYNC_INTERVAL_MS;
  }
  return sinceLastMs >= SLOW_SYNC_INTERVAL_MS;
}

/**
 * Earliest future timestamp when any active/retryable/paused pull-request sync group becomes due,
 * or `Infinity` when all visible links are settled/finalized and idle.
 */
export function nextPullRequestSyncDueAtMs(state: PullRequestSyncCadenceState): number {
  if (state.pendingRequests.size > 0) return state.nowMs;
  let earliest = Number.POSITIVE_INFINITY;
  for (const [key, entries] of state.groups) {
    const snapshotOf = (entry: PullRequestLinkEntry) =>
      state.syncedSnapshots?.get(key) ?? entry.link.snapshot;
    const active = entries.filter((entry) => isUnsettledThread(entry.thread));
    if (active.length === 0 && !state.requested.has(key) && !state.retryStacks.has(key)) continue;
    const failed = state.failedReads.get(key);
    const last = state.lastSyncedAt.get(key);
    const pauseAt = state.pausedUntil.get(pullRequestPauseKeyOf(entries[0]!)) ?? 0;
    const hasUnsyncedSnapshot = active.some((entry) => snapshotOf(entry) === null);
    let baseDueAt: number;
    if (state.missing.has(key)) {
      baseDueAt = (last ?? state.nowMs) + SLOW_SYNC_INTERVAL_MS;
    } else if (failed !== undefined) {
      baseDueAt = failed.retryAtMs;
    } else if (state.requested.has(key) && pauseAt <= state.nowMs) {
      baseDueAt = state.nowMs + ACTIVE_SYNC_INTERVAL_MS;
    } else if (state.retryStacks.has(key)) {
      baseDueAt = state.nowMs + ACTIVE_SYNC_INTERVAL_MS;
    } else if (hasUnsyncedSnapshot) {
      baseDueAt = (last ?? state.nowMs) + ACTIVE_SYNC_INTERVAL_MS;
    } else if (
      active.every((entry) =>
        isFinalPullRequestEntry(
          { ...entry, link: { ...entry.link, snapshot: snapshotOf(entry) } },
          state.nowMs,
        ),
      )
    ) {
      continue;
    } else {
      const open = active.filter((entry) => snapshotOf(entry)?.state === "open");
      if (open.length > 0) {
        const quiet = open.every((entry) => {
          const updatedAt = snapshotOf(entry)?.updatedAt;
          return updatedAt != null && state.nowMs - Date.parse(updatedAt) >= QUIET_AFTER_MS;
        });
        baseDueAt =
          (last ?? state.nowMs) + (quiet ? QUIET_SYNC_INTERVAL_MS : ACTIVE_SYNC_INTERVAL_MS);
      } else {
        baseDueAt = (last ?? state.nowMs) + SLOW_SYNC_INTERVAL_MS;
      }
    }
    earliest = Math.min(earliest, Math.max(state.nowMs, baseDueAt, pauseAt));
  }
  return earliest;
}

export type SyncSnapshotFields = PullRequestSummary;
