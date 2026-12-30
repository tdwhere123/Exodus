// @effect-diagnostics-next-line nodeBuiltinImport:off -- Platform-specific path helpers must honor the target host platform even in cross-platform tests.
import * as NodePath from "node:path";

import type { ManagedLaunch } from "../../../../host/admission/managedLaunch.ts";

export const CONTAINER_WORKSPACE_ROOT = "/workspace";

type IsolatedExec = NonNullable<ManagedLaunch["isolatedExec"]>;

export const isDesktopManagedPlatform = (platform: NodeJS.Platform): boolean =>
  platform === "win32" || platform === "darwin";

export type IsolatedGitMappingResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly detail: string };

const hostPathFor = (platform: NodeJS.Platform) =>
  platform === "win32" ? NodePath.win32 : NodePath.posix;

export function isHostAbsolutePath(value: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") {
    return (
      /^[A-Za-z]:[\\/]/.test(value) ||
      value.startsWith("\\\\") ||
      value.startsWith("/") ||
      value.startsWith("\\")
    );
  }
  return value.startsWith("/");
}

export function mapHostPathToContainer(
  targetPath: string,
  hostCwd: string,
  canonicalCwd: string | undefined,
  platform: NodeJS.Platform,
): IsolatedGitMappingResult<string> {
  if (targetPath.length === 0 || targetPath.includes("\0")) {
    return { ok: false, detail: "Invalid Git path for isolated execution." };
  }
  const pathApi = hostPathFor(platform);
  const primary = pathApi.resolve(hostCwd);
  const canonical = canonicalCwd === undefined ? undefined : pathApi.resolve(canonicalCwd);
  const roots = canonical && canonical !== primary ? [primary, canonical] : [primary];
  const absolute = isHostAbsolutePath(targetPath, platform);
  for (const root of roots) {
    const resolved = absolute ? pathApi.normalize(targetPath) : pathApi.resolve(root, targetPath);
    const relative = pathApi.relative(root, resolved);
    if (relative === "") return { ok: true, value: CONTAINER_WORKSPACE_ROOT };
    if (
      relative !== ".." &&
      !relative.startsWith(`..${pathApi.sep}`) &&
      !pathApi.isAbsolute(relative)
    ) {
      const posixRelative = platform === "win32" ? relative.replaceAll("\\", "/") : relative;
      return { ok: true, value: `${CONTAINER_WORKSPACE_ROOT}/${posixRelative}` };
    }
  }
  return { ok: false, detail: "Git path is outside the isolated workspace directory." };
}

export function restoreContainerPath(
  value: string,
  hostRoot: string,
  platform: NodeJS.Platform,
): string {
  const pathApi = hostPathFor(platform);
  const normalizedRoot = pathApi.resolve(hostRoot);
  if (value === CONTAINER_WORKSPACE_ROOT) return normalizedRoot;
  if (value.startsWith(`${CONTAINER_WORKSPACE_ROOT}/`)) {
    const relative = value.slice(CONTAINER_WORKSPACE_ROOT.length + 1);
    if (relative.length === 0) return normalizedRoot;
    return platform === "win32"
      ? pathApi.join(normalizedRoot, ...relative.split("/"))
      : pathApi.join(normalizedRoot, relative);
  }
  return value;
}

function unquoteGitCQuoted(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch !== "\\" || i + 1 >= value.length) {
      result += ch;
      continue;
    }
    i += 1;
    const next = value[i]!;
    result += next === "n" ? "\n" : next === "r" ? "\r" : next === "t" ? "\t" : next;
  }
  return result;
}

function parseGitAlternateObjectDirectories(
  raw: string,
  platform: NodeJS.Platform,
): ReadonlyArray<string> {
  const separator = platform === "win32" ? ";" : ":";
  const entries: string[] = [];
  let index = 0;
  while (index < raw.length) {
    if (raw[index] === '"') {
      index += 1;
      let body = "";
      while (index < raw.length) {
        const ch = raw[index]!;
        if (ch === "\\" && index + 1 < raw.length) {
          body += ch + raw[index + 1]!;
          index += 2;
          continue;
        }
        if (ch === '"') {
          index += 1;
          break;
        }
        body += ch;
        index += 1;
      }
      entries.push(unquoteGitCQuoted(body));
      if (raw[index] === separator) index += 1;
    } else {
      const nextSep = raw.indexOf(separator, index);
      const end = nextSep === -1 ? raw.length : nextSep;
      const entry = raw.slice(index, end);
      if (entry.length > 0) entries.push(entry);
      index = nextSep === -1 ? raw.length : nextSep + 1;
    }
  }
  return entries;
}

const quoteAlternateEntry = (entry: string) =>
  /[:"\\\n\r\t]/.test(entry) ? `"${entry.replace(/[\\"]/g, "\\$&")}"` : entry;

const SAFE_SCALAR_GIT_ENV_KEYS = new Set([
  "GIT_OPTIONAL_LOCKS",
  "GIT_TERMINAL_PROMPT",
  "GIT_NO_LAZY_FETCH",
  "GIT_PROGRESS_DELAY",
  "LANGUAGE",
  "LC_ALL",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_AUTHOR_DATE",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_COMMITTER_DATE",
  "GIT_CONFIG_COUNT",
]);

const SAFE_PATH_GIT_ENV_KEYS = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_QUARANTINE_PATH",
  "GIT_TRACE2_EVENT",
]);

const GIT_CONFIG_INDEXED_ENV_KEY = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;

export function buildIsolatedGitEnvAssignments(
  explicitGitEnv: NodeJS.ProcessEnv | undefined,
  hostCwd: string,
  canonicalCwd: string | undefined,
  platform: NodeJS.Platform,
): IsolatedGitMappingResult<ReadonlyArray<string>> {
  if (explicitGitEnv === undefined) return { ok: true, value: [] };
  const assignments: string[] = [];
  for (const [key, value] of Object.entries(explicitGitEnv)) {
    if (value === undefined) continue;
    if (key.includes("\0") || key.includes("=") || value.includes("\0")) {
      return { ok: false, detail: `Invalid Git environment assignment for ${key}.` };
    }
    if (key === "GIT_ASKPASS") {
      if (value !== "") {
        return {
          ok: false,
          detail: "Host credential helper GIT_ASKPASS is not allowed in isolated Git.",
        };
      }
      assignments.push("GIT_ASKPASS=");
      continue;
    }
    if (SAFE_SCALAR_GIT_ENV_KEYS.has(key) || GIT_CONFIG_INDEXED_ENV_KEY.test(key)) {
      assignments.push(`${key}=${value}`);
      continue;
    }
    if (SAFE_PATH_GIT_ENV_KEYS.has(key)) {
      const mapped = mapHostPathToContainer(value, hostCwd, canonicalCwd, platform);
      if (!mapped.ok) return mapped;
      assignments.push(`${key}=${mapped.value}`);
      continue;
    }
    if (key === "GIT_ALTERNATE_OBJECT_DIRECTORIES") {
      const mappedEntries: string[] = [];
      for (const entry of parseGitAlternateObjectDirectories(value, platform)) {
        const mapped = mapHostPathToContainer(entry, hostCwd, canonicalCwd, platform);
        if (!mapped.ok) return mapped;
        mappedEntries.push(quoteAlternateEntry(mapped.value));
      }
      if (mappedEntries.length > 0) {
        assignments.push(`GIT_ALTERNATE_OBJECT_DIRECTORIES=${mappedEntries.join(":")}`);
      }
    }
  }
  return { ok: true, value: assignments };
}

const GLOBAL_PATH_VALUE_OPTIONS = new Set(["-C", "--git-dir", "--work-tree"]);
const GLOBAL_PATH_EQUALS_PREFIXES = ["--git-dir=", "--work-tree=", "--exec-path="];
const GLOBAL_NON_PATH_VALUE_OPTIONS = new Set(["-c", "--namespace", "--config-env"]);
const SUBCOMMAND_PATH_EQUALS_PREFIXES = [
  "--git-dir=",
  "--work-tree=",
  "--file=",
  "--output=",
  "--reference=",
  "--reference-if-able=",
  "--template=",
  "--separate-git-dir=",
  "--object-dir=",
];
const MESSAGE_SUBCOMMANDS = new Set(["commit", "commit-tree", "tag", "merge", "notes"]);
const FORMAT_SUBCOMMANDS = new Set(["log", "for-each-ref", "show", "rev-list", "branch", "tag"]);
const WORKTREE_PATH_OPERATIONS = new Set(["add", "remove", "unlock", "lock", "move"]);

function parseGitSubcommand(args: ReadonlyArray<string>) {
  let index = 0;
  while (index < args.length) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) return { subcommand: arg, subcommandIndex: index };
    index += GLOBAL_PATH_VALUE_OPTIONS.has(arg) || GLOBAL_NON_PATH_VALUE_OPTIONS.has(arg) ? 2 : 1;
  }
  return { subcommand: undefined, subcommandIndex: args.length };
}

export function mapIsolatedGitArgs(
  args: ReadonlyArray<string>,
  hostCwd: string,
  canonicalCwd: string | undefined,
  platform: NodeJS.Platform,
): IsolatedGitMappingResult<ReadonlyArray<string>> {
  const mapped: string[] = [];
  let index = 0;
  let subcommand: string | undefined;

  while (index < args.length) {
    const arg = args[index]!;
    if (!arg.startsWith("-")) {
      subcommand = arg;
      mapped.push(arg);
      index += 1;
      break;
    }
    if (GLOBAL_PATH_VALUE_OPTIONS.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) {
        mapped.push(arg);
        index += 1;
        break;
      }
      const next = mapHostPathToContainer(value, hostCwd, canonicalCwd, platform);
      if (!next.ok) return next;
      mapped.push(arg, next.value);
      index += 2;
      continue;
    }
    const matchedPrefix = GLOBAL_PATH_EQUALS_PREFIXES.find((prefix) => arg.startsWith(prefix));
    if (matchedPrefix !== undefined) {
      const next = mapHostPathToContainer(
        arg.slice(matchedPrefix.length),
        hostCwd,
        canonicalCwd,
        platform,
      );
      if (!next.ok) return next;
      mapped.push(`${matchedPrefix}${next.value}`);
      index += 1;
      continue;
    }
    if (GLOBAL_NON_PATH_VALUE_OPTIONS.has(arg)) {
      mapped.push(arg);
      if (args[index + 1] !== undefined) {
        mapped.push(args[index + 1]!);
        index += 2;
      } else {
        index += 1;
      }
      continue;
    }
    mapped.push(arg);
    index += 1;
  }

  let afterDoubleDash = false;
  let worktreeAction: string | undefined;
  let worktreePositionalsSeen = 0;
  while (index < args.length) {
    const arg = args[index]!;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      mapped.push(arg);
      index += 1;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      if (
        (subcommand !== undefined &&
          MESSAGE_SUBCOMMANDS.has(subcommand) &&
          (arg === "-m" || arg === "--message")) ||
        (subcommand === "worktree" && arg === "--reason") ||
        (subcommand !== undefined &&
          FORMAT_SUBCOMMANDS.has(subcommand) &&
          (arg === "--format" || arg === "--pretty" || arg === "--grep"))
      ) {
        mapped.push(arg);
        if (args[index + 1] !== undefined) {
          mapped.push(args[index + 1]!);
          index += 2;
        } else {
          index += 1;
        }
        continue;
      }
      if (
        arg === "-F" ||
        arg === "--file" ||
        arg === "--output" ||
        (subcommand === "config" && arg === "-f")
      ) {
        mapped.push(arg);
        const value = args[index + 1];
        if (value !== undefined) {
          if (value !== "-" && isHostAbsolutePath(value, platform)) {
            const next = mapHostPathToContainer(value, hostCwd, canonicalCwd, platform);
            if (!next.ok) return next;
            mapped.push(next.value);
          } else {
            mapped.push(value);
          }
          index += 2;
        } else {
          index += 1;
        }
        continue;
      }
      const matchedPrefix = SUBCOMMAND_PATH_EQUALS_PREFIXES.find((prefix) =>
        arg.startsWith(prefix),
      );
      if (matchedPrefix !== undefined) {
        const value = arg.slice(matchedPrefix.length);
        if (value !== "-" && isHostAbsolutePath(value, platform)) {
          const next = mapHostPathToContainer(value, hostCwd, canonicalCwd, platform);
          if (!next.ok) return next;
          mapped.push(`${matchedPrefix}${next.value}`);
        } else {
          mapped.push(arg);
        }
        index += 1;
        continue;
      }
      mapped.push(arg);
      index += 1;
      continue;
    }

    if (subcommand === "config" && !afterDoubleDash) {
      mapped.push(arg);
      index += 1;
      continue;
    }
    if (subcommand === "worktree" && worktreeAction === undefined && !afterDoubleDash) {
      worktreeAction = arg;
      mapped.push(arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("file://")) {
      return { ok: false, detail: "Host file:// URLs are not allowed in isolated Git execution." };
    }
    const isWorktreePathArg =
      subcommand === "worktree" &&
      worktreeAction !== undefined &&
      WORKTREE_PATH_OPERATIONS.has(worktreeAction) &&
      worktreePositionalsSeen === 0;
    if (subcommand === "worktree" && worktreeAction !== undefined) {
      worktreePositionalsSeen += 1;
    }
    if (isHostAbsolutePath(arg, platform) || isWorktreePathArg) {
      const next = mapHostPathToContainer(arg, hostCwd, canonicalCwd, platform);
      if (!next.ok) return next;
      mapped.push(next.value);
      index += 1;
      continue;
    }
    mapped.push(arg);
    index += 1;
  }

  return { ok: true, value: mapped };
}

export function prepareIsolatedGitInvocation(input: {
  readonly isolatedExec: IsolatedExec;
  readonly hostCwd: string;
  readonly canonicalCwd?: string | undefined;
  readonly hostPlatform: NodeJS.Platform;
  readonly args: ReadonlyArray<string>;
  readonly gitEnv?: NodeJS.ProcessEnv | undefined;
}): IsolatedGitMappingResult<{
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}> {
  const mappedArgs = mapIsolatedGitArgs(
    input.args,
    input.hostCwd,
    input.canonicalCwd,
    input.hostPlatform,
  );
  if (!mappedArgs.ok) return mappedArgs;
  const envAssignments = buildIsolatedGitEnvAssignments(
    input.gitEnv,
    input.hostCwd,
    input.canonicalCwd,
    input.hostPlatform,
  );
  if (!envAssignments.ok) return envAssignments;
  return {
    ok: true,
    value: {
      command: input.isolatedExec.command,
      args: [
        ...input.isolatedExec.args,
        ...(envAssignments.value.length > 0 ? ["env", ...envAssignments.value] : []),
        "git",
        ...mappedArgs.value,
      ],
    },
  };
}

const REV_PARSE_PATH_OPTIONS = new Set([
  "--show-toplevel",
  "--git-common-dir",
  "--git-dir",
  "--absolute-git-dir",
  "--git-path",
  "--shared-index-path",
  "--superproject-working-tree",
]);

function restoreAlternateLine(line: string, hostRoot: string, platform: NodeJS.Platform): string {
  const prefix = "alternate: ";
  if (!line.startsWith(prefix)) return line;
  const rawValue = line.slice(prefix.length);
  if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
    const unquoted = unquoteGitCQuoted(rawValue.slice(1, -1));
    const restored = restoreContainerPath(unquoted, hostRoot, platform);
    return restored === unquoted ? line : `${prefix}"${restored.replace(/[\\"]/g, "\\$&")}"`;
  }
  const restored = restoreContainerPath(rawValue, hostRoot, platform);
  return restored === rawValue ? line : `${prefix}${restored}`;
}

export function restoreIsolatedGitStdout(
  originalArgs: ReadonlyArray<string>,
  stdout: string,
  hostRoot: string,
  platform: NodeJS.Platform,
): string {
  if (stdout.length === 0 || !stdout.includes(CONTAINER_WORKSPACE_ROOT)) return stdout;
  const { subcommand, subcommandIndex } = parseGitSubcommand(originalArgs);
  const subArgs = originalArgs.slice(subcommandIndex + 1);

  if (subcommand === "rev-parse") {
    if (!subArgs.some((arg) => REV_PARSE_PATH_OPTIONS.has(arg))) return stdout;
    return stdout
      .split("\n")
      .map((line) => restoreContainerPath(line, hostRoot, platform))
      .join("\n");
  }
  if (subcommand === "worktree" && subArgs[0] === "list" && subArgs.includes("--porcelain")) {
    const delimiter = subArgs.includes("-z") ? "\0" : "\n";
    return stdout
      .split(delimiter)
      .map((entry) => {
        if (!entry.startsWith("worktree ")) return entry;
        const containerPath = entry.slice("worktree ".length);
        const restored = restoreContainerPath(containerPath, hostRoot, platform);
        return restored === containerPath ? entry : `worktree ${restored}`;
      })
      .join(delimiter);
  }
  if (subcommand === "count-objects") {
    return stdout
      .split("\n")
      .map((line) => restoreAlternateLine(line, hostRoot, platform))
      .join("\n");
  }
  return stdout;
}
