import {
  EXODUS_PROJECT_FILE_NAME,
  GitCommandError,
  TaskFolderError,
  type ProjectTrackedFolder,
  type TaskFolder,
} from "@exodus/contracts/workspace";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { parseExodusProjectFile } from "@exodus/shared/exodusProjectFile";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import {
  removeEmptyDirectory,
  type RemoveEmptyDirectoryError,
} from "../../../source-control/git/worktrees/removeEmptyDirectory.ts";
import { parseGitmodulesPaths } from "../WorkspaceFolders.ts";
import { isWithinRoot } from "../WorkspacePaths.ts";

export const REPOSITORY_CONCURRENCY = 4;
export const LAYOUT_COMMAND_TIMEOUT_MS = 600_000;
const BRANCH_NAME_ATTEMPTS = 50;

/** What a new task folder will hold, decided before anything is created. */
export interface TaskFolderPlan {
  readonly projectId: ProjectId;
  readonly projectRoot: string;
  readonly projectIsRepository: boolean;
  readonly anchor: string;
  /** The tracked Git folders that get a worktree. */
  readonly repositories: ReadonlyArray<ProjectTrackedFolder>;
  /** Every tracked Git folder. None is linked into a plain project folder: a link is the original. */
  readonly trackedRepositories: ReadonlyArray<string>;
}

export interface TaskFolderCheckout {
  readonly worktreePath: string;
  /** The checkout this is a worktree of. */
  readonly repositoryPath: string;
}

export interface TaskFolderRemoval {
  readonly removed: ReadonlyArray<string>;
  readonly kept: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
}

export const isTaskFolderError = Schema.is(TaskFolderError);
export const isGitCommandError = Schema.is(GitCommandError);

export const failureDetail = (cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  "detail" in cause &&
  typeof cause.detail === "string"
    ? cause.detail
    : cause instanceof Error
      ? cause.message
      : String(cause);

export const failTaskFolder =
  (operation: TaskFolderError["operation"], prefix: string) =>
  (cause: unknown): TaskFolderError =>
    new TaskFolderError({ operation, detail: `${prefix}: ${failureDetail(cause)}`, cause });

/** The deepest folder that holds every one of `folders`, or null when they share none. */
export const commonAncestor = (path: Path.Path, folders: ReadonlyArray<string>) => {
  let ancestor = folders[0]!;
  for (const folder of folders.slice(1)) {
    while (!isWithinRoot(path, folder, ancestor)) {
      const parent = path.dirname(ancestor);
      // Two Windows drives meet nowhere, and a drive root is its own parent.
      if (parent === ancestor) return null;
      ancestor = parent;
    }
  }
  return ancestor;
};

/**
 * The folder a task folder mirrors: the deepest one holding the project and every tracked
 * repository that shares a root with it. The rest are `unreachable` and cannot be laid out.
 */
export const layoutAnchor = (
  path: Path.Path,
  projectRoot: string,
  repositories: ReadonlyArray<string>,
) => {
  let anchor = projectRoot;
  const unreachable: string[] = [];
  for (const repository of repositories) {
    const shared = commonAncestor(path, [anchor, repository]);
    if (shared === null) unreachable.push(repository);
    else anchor = shared;
  }
  return { anchor, unreachable };
};

export const mappedTaskPath = (
  path: Path.Path,
  taskFolder: Pick<TaskFolder, "root" | "anchor">,
  source: string,
) => path.join(taskFolder.root, path.relative(taskFolder.anchor, source));

export const pathDepth = (path: Path.Path, target: string) =>
  path.resolve(target).split(path.sep).length;

// Git stores branches as files, so a name also collides with one it nests under or contains.
export const collidesBranchName = (existing: string, candidate: string) =>
  existing === candidate ||
  existing.startsWith(`${candidate}/`) ||
  candidate.startsWith(`${existing}/`);

export const freeBranchName = (
  operation: TaskFolderError["operation"],
  branch: string,
  names: ReadonlyArray<ReadonlyArray<string>>,
) => {
  for (let attempt = 1; attempt <= BRANCH_NAME_ATTEMPTS; attempt++) {
    const candidate = attempt === 1 ? branch : `${branch}-${attempt}`;
    if (!names.some((list) => list.some((existing) => collidesBranchName(existing, candidate))))
      return Effect.succeed(candidate);
  }
  return Effect.fail(
    new TaskFolderError({
      operation,
      detail: `No branch name based on "${branch}" is free in every repository.`,
    }),
  );
};

interface FsEnv {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}

const pathExists = (env: FsEnv, target: string) =>
  env.fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false));

const isGitRepository = (env: FsEnv, folder: string) =>
  pathExists(env, env.path.join(folder, ".git"));

const isOccupied = Effect.fnUntraced(function* (env: FsEnv, target: string) {
  if (!(yield* pathExists(env, target))) return false;
  const isDirectory = (yield* env.fileSystem.stat(target).pipe(Effect.option)).pipe(
    Option.exists((info) => info.type === "Directory"),
  );
  if (!isDirectory) return true;
  return (
    (yield* env.fileSystem.readDirectory(target).pipe(Effect.orElseSucceed(() => [""]))).length > 0
  );
});

// The repository that pins a submodule owns its checkout: Git, a hook or a setup script puts it
// in that repository's worktree, so it never gets one of its own here.
const isSubmodulePath = Effect.fnUntraced(function* (env: FsEnv, folder: string) {
  for (
    let owner = env.path.dirname(folder);
    owner !== env.path.dirname(owner);
    owner = env.path.dirname(owner)
  ) {
    if (!(yield* isGitRepository(env, owner))) continue;
    const declared = yield* env.fileSystem
      .readFileString(env.path.join(owner, ".gitmodules"))
      .pipe(Effect.orElseSucceed(() => ""));
    return parseGitmodulesPaths(declared).includes(
      env.path.relative(owner, folder).split(env.path.sep).join("/"),
    );
  }
  return false;
});

// A project that lays its own thread folder out says so in its `exodus.json`.
const readWorktreeLayout = (env: FsEnv, projectRoot: string) =>
  env.fileSystem.readFileString(env.path.join(projectRoot, EXODUS_PROJECT_FILE_NAME)).pipe(
    Effect.map((contents) => parseExodusProjectFile(contents)?.worktreeLayout ?? null),
    Effect.orElseSucceed(() => null),
  );

/** Where a folder's `.git` file points, or null when `.git` is a directory or absent. */
const gitDirPointer = Effect.fnUntraced(function* (env: FsEnv, folder: string) {
  const pointer = yield* env.fileSystem
    .readFileString(env.path.join(folder, ".git"))
    .pipe(Effect.orElseSucceed(() => ""));
  const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(pointer)?.[1];
  return gitDir === undefined ? null : env.path.resolve(folder, gitDir);
});

// A repository that is itself a linked worktree registers worktrees under the Git dir it shares.
const commonGitDir = Effect.fnUntraced(function* (env: FsEnv, repositoryPath: string) {
  const gitDir = yield* gitDirPointer(env, repositoryPath);
  if (gitDir === null) return env.path.join(repositoryPath, ".git");
  const common = (yield* env.fileSystem
    .readFileString(env.path.join(gitDir, "commondir"))
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  return common === "" ? gitDir : env.path.resolve(gitDir, common);
});

/** The checkout's own Git directory when it is a worktree linked to its repository. */
const linkedGitDirFor = Effect.fnUntraced(function* (env: FsEnv, checkout: TaskFolderCheckout) {
  const real = (target: string) =>
    env.fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => target));
  const resolved = yield* gitDirPointer(env, checkout.worktreePath);
  if (
    resolved === null ||
    !isWithinRoot(
      env.path,
      yield* real(resolved),
      env.path.join(yield* real(yield* commonGitDir(env, checkout.repositoryPath)), "worktrees"),
    )
  )
    return null;
  // Git registers one path per worktree: a copy of the checkout elsewhere points here too.
  const registered = (yield* env.fileSystem
    .readFileString(env.path.join(resolved, "gitdir"))
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  return registered !== "" &&
    (yield* real(env.path.dirname(registered))) === (yield* real(checkout.worktreePath))
    ? resolved
    : null;
});

// What a layout command leaves must be a checkout this service can later remove, restore and
// rename: a worktree linked to the repository, on the thread's branch. Null when it is.
const unadoptableFor = Effect.fnUntraced(function* (
  env: FsEnv,
  checkout: TaskFolderCheckout,
  branch: string,
) {
  const resolved = yield* linkedGitDirFor(env, checkout);
  if (resolved === null)
    return `${checkout.worktreePath} is not a Git worktree of ${checkout.repositoryPath}`;
  const head = (yield* env.fileSystem
    .readFileString(env.path.join(resolved, "HEAD"))
    .pipe(Effect.orElseSucceed(() => ""))).trim();
  return head === `ref: refs/heads/${branch}`
    ? null
    : `${checkout.worktreePath} is not on the branch ${branch}`;
});

/**
 * Stands in for a folder that is not a repository: every entry links to the original, so
 * nothing is copied, except the folders that lead to a tracked repository, which are real so a
 * worktree can sit in them.
 */
const linkFolderFor: (
  env: FsEnv,
  source: string,
  target: string,
  trackedRepositories: ReadonlyArray<string>,
  skip?: string,
) => Effect.Effect<void, PlatformError.PlatformError> = Effect.fnUntraced(
  function* (env, source, target, trackedRepositories, skip) {
    yield* env.fileSystem.makeDirectory(target, { recursive: true });
    for (const name of yield* env.fileSystem.readDirectory(source)) {
      const entry = env.path.join(source, name);
      const link = env.path.join(target, name);
      if (name === ".git" || name === skip || trackedRepositories.includes(entry)) continue;
      if (yield* pathExists(env, link)) continue;
      if (trackedRepositories.some((repository) => isWithinRoot(env.path, repository, entry))) {
        yield* linkFolderFor(env, entry, link, trackedRepositories);
      } else {
        yield* env.fileSystem.symlink(entry, link);
      }
    }
  },
);

/**
 * Makes room for a worktree at `relative` inside a linked folder: a link on the way becomes a
 * real folder linking its other entries. Anything there that this service did not link stays.
 */
const openLinkedPathFor = Effect.fnUntraced(function* (
  env: FsEnv,
  source: string,
  target: string,
  relative: string,
) {
  const segments = relative.split(env.path.sep);
  for (const [index, segment] of segments.entries()) {
    source = env.path.join(source, segment);
    target = env.path.join(target, segment);
    const last = index === segments.length - 1;
    const link = yield* env.fileSystem.readLink(target).pipe(Effect.option);
    if (Option.isSome(link)) {
      if (env.path.resolve(env.path.dirname(target), link.value) !== source) return false;
      yield* env.fileSystem.remove(target);
      if (!last) yield* linkFolderFor(env, source, target, [], segments[index + 1]);
    } else if (!last) {
      yield* env.fileSystem.makeDirectory(target, { recursive: true });
    }
  }
  return true;
});

/** Unlinks links and removes the folders that leaves empty; files and checkouts stay. */
const removeLinksFor: (
  env: FsEnv,
  target: string,
) => Effect.Effect<boolean, PlatformError.PlatformError | RemoveEmptyDirectoryError> =
  Effect.fnUntraced(function* (env, target) {
    if (Option.isSome(yield* env.fileSystem.readLink(target).pipe(Effect.option))) {
      yield* env.fileSystem.remove(target);
      return true;
    }
    if (!(yield* pathExists(env, target))) return true;
    if ((yield* env.fileSystem.stat(target)).type !== "Directory") return false;
    if (yield* isGitRepository(env, target)) return false;
    let empty = true;
    for (const name of yield* env.fileSystem.readDirectory(target)) {
      if (!(yield* removeLinksFor(env, env.path.join(target, name)))) empty = false;
    }
    return empty && (yield* removeEmptyDirectory(target));
  });

/** Whether `removeLinks` would leave nothing: only links and folders of links are inside. */
const holdsOnlyLinksFor: (
  env: FsEnv,
  target: string,
) => Effect.Effect<boolean, PlatformError.PlatformError> = Effect.fnUntraced(
  function* (env, target) {
    if (Option.isSome(yield* env.fileSystem.readLink(target).pipe(Effect.option))) return true;
    if (!(yield* pathExists(env, target))) return true;
    if ((yield* env.fileSystem.stat(target)).type !== "Directory") return false;
    if (yield* isGitRepository(env, target)) return false;
    for (const name of yield* env.fileSystem.readDirectory(target)) {
      if (!(yield* holdsOnlyLinksFor(env, env.path.join(target, name)))) return false;
    }
    return true;
  },
);

export const makeTaskFolderFs = (fileSystem: FileSystem.FileSystem, path: Path.Path) => {
  const env: FsEnv = { fileSystem, path };
  return {
    exists: (target: string) => pathExists(env, target),
    isRepository: (folder: string) => isGitRepository(env, folder),
    occupied: (target: string) => isOccupied(env, target),
    isSubmodule: (folder: string) => isSubmodulePath(env, folder),
    worktreeLayout: (projectRoot: string) => readWorktreeLayout(env, projectRoot),
    linkedGitDir: (checkout: TaskFolderCheckout) => linkedGitDirFor(env, checkout),
    unadoptable: (checkout: TaskFolderCheckout, branch: string) =>
      unadoptableFor(env, checkout, branch),
    linkFolder: (
      source: string,
      target: string,
      trackedRepositories: ReadonlyArray<string>,
      skip?: string,
    ) => linkFolderFor(env, source, target, trackedRepositories, skip),
    openLinkedPath: (source: string, target: string, relative: string) =>
      openLinkedPathFor(env, source, target, relative),
    removeLinks: (target: string) => removeLinksFor(env, target),
    holdsOnlyLinks: (target: string) => holdsOnlyLinksFor(env, target),
  };
};

export type TaskFolderFs = ReturnType<typeof makeTaskFolderFs>;
