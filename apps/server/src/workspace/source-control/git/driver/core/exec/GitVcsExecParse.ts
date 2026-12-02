import { gitConfigEnv } from "../../VcsProcess.ts";
import * as GitVcsDriver from "../../GitVcsDriverContract.ts";

export function splitNullSeparatedPaths(input: string, truncated: boolean): string[] {
  const parts = input.split("\0");
  if (parts.length === 0) return [];

  if (truncated && parts[parts.length - 1]?.length) {
    parts.pop();
  }

  return parts.filter((value) => value.length > 0);
}
export function splitNullSeparatedGitStdoutPaths(
  result: Pick<GitVcsDriver.ExecuteGitResult, "stdout" | "stdoutTruncated">,
): string[] {
  return splitNullSeparatedPaths(result.stdout, result.stdoutTruncated);
}

export const windowsLongPathConfigEnv = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv =>
  platform === "win32" ? gitConfigEnv(env, "core.longpaths", "true", platform) : {};

export function sanitizeRemoteName(value: string): string {
  const sanitized = value
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "fork";
}

export function parseRemoteFetchUrls(stdout: string): Map<string, string> {
  const remotes = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    // Git tabs the URL and spaces the direction; partial clones append `(fetch) [blob:none]`.
    const match = /^(\S+)\t(.+) \((fetch|push)\)(?:\s+\[[^\]]+\])?$/.exec(line);
    if (!match) continue;
    const [, remoteName = "", remoteUrl = "", direction = ""] = match;
    if (direction !== "fetch" || remoteName.length === 0 || remoteUrl.length === 0) continue;
    remotes.set(remoteName, remoteUrl);
  }
  return remotes;
}

export function privateObjectDirectoryEnv(
  hostPlatform: NodeJS.Platform,
  privateObjects: string,
  repositoryObjects: string,
  countObjects: string,
): NodeJS.ProcessEnv {
  // Git prints an entry C-quoted when it needs quoting; quote the rest the same way, so a
  // path holding the list separator stays one entry (Git 2.11.1+).
  const quoted = (entry: string) =>
    entry.startsWith('"') ? entry : `"${entry.replace(/[\\"]/g, "\\$&")}"`;
  const alternates = [
    repositoryObjects,
    ...countObjects
      .split("\n")
      .flatMap((line) =>
        line.startsWith("alternate: ") ? [line.slice("alternate: ".length)] : [],
      ),
  ];
  return {
    GIT_OBJECT_DIRECTORY: privateObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates
      .map(quoted)
      .join(hostPlatform === "win32" ? ";" : ":"),
  } satisfies NodeJS.ProcessEnv;
}
