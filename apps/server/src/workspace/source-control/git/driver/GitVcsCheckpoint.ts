export const HEAD_MOVES_SCAN_LIMIT = 512;
export const HEAD_MARK_TRAILER = "T3-Head-Moved-At";
export const HEAD_MARK_TRAILER_PATTERN = new RegExp(`^${HEAD_MARK_TRAILER}: (\\d+) (\\d+)$`, "m");

export const FLAGGED_INDEX_ENTRIES_MAX_BYTES = 1024 * 1024;
export const CHECKPOINT_RECOVERY_MAX_CANDIDATES = 64;
export const CHECKPOINT_RECOVERY_TIMEOUT = "5 seconds";

export const excludedPathspecs = (excludePaths: ReadonlyArray<string> | undefined) =>
  (excludePaths ?? []).map((relativePath) => `:(exclude,literal)${relativePath}`);

export const CHECKPOINT_INDEX_CONFIG = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "sparse.expectFilesOutsideOfPatterns=false",
  "-c",
  "core.splitIndex=false",
  "-c",
  "splitIndex.sharedIndexExpire=never",
] as const;

export const CHECKPOINT_IDENTITY: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "T3 Code",
  GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
  GIT_COMMITTER_NAME: "T3 Code",
  GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
};

export const CAPTURE_REPOSITORY_REV_PARSE_ARGS = [
  "rev-parse",
  "--path-format=absolute",
  "--git-common-dir",
  "--git-path",
  "index",
  "--show-toplevel",
  "--show-prefix",
  "--verify",
  "--quiet",
  "HEAD",
] as const;

export const checkpointDurableWrite = (hostPlatform: string) =>
  [
    "-c",
    "core.fsync=objects,reference",
    "-c",
    "core.fsyncMethod=fsync",
    ...(hostPlatform === "darwin" || hostPlatform === "win32"
      ? ["-c", "core.fsyncMethod=batch"]
      : []),
  ] as const;

export const checkpointLongPaths = (hostPlatform: string) =>
  hostPlatform === "win32" ? (["-c", "core.longpaths=true"] as const) : [];

export const readHeadMovesArgs = (limit: number) =>
  [
    "-c",
    "log.showSignature=false",
    "log",
    "--walk-reflogs",
    "-n",
    String(limit),
    "--date=unix",
    "--format=%H %gd %gs",
    "HEAD",
    "--",
  ] as const;

const REF_MOVE_REFLOG_SUBJECT =
  /^(?:$|(?:checkout|reset|branch|clone|fetch)\b|[^:]*\((?:start|finish|abort|reset)\): |(?:merge|pull|rebase|cherry-pick)\b[^()]*: fast-forward$)/i;

export function parseCheckpointReflogEntry(line: string) {
  const [commit = "", selector = "", ...subject] = line.split(" ");
  return {
    commit,
    fetched: selector.startsWith("refs/remotes/"),
    subject: subject.join(" "),
  };
}

export function isLocalReflogCreation(entry: ReturnType<typeof parseCheckpointReflogEntry>) {
  return !entry.fetched && !REF_MOVE_REFLOG_SUBJECT.test(entry.subject);
}

export const hasStderrLine = (stderr: string, prefixes: ReadonlyArray<string>) =>
  stderr.split("\n").some((line) => prefixes.some((prefix) => line.startsWith(prefix)));

export const gitSupportsRemergeDiff = (versionOutput: string): boolean => {
  const match = /^git version (\d+)\.(\d+)/.exec(versionOutput);
  if (match === null) return false;
  const major = Number(match[1]);
  return major > 2 || (major === 2 && Number(match[2]) >= 36);
};
