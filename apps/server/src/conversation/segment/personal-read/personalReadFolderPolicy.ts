import {
  canonicalStatePath,
  isPathWithin,
  isExcludedPersonalReadRelativePath,
} from "@exodus/shared/devHome";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { validateDirectoryAccessPath } from "../projectAccessRequest.ts";

export type RootFailure = "unavailable" | "protected" | "outside_home" | "overlap";
export type PersonalRootIdentity = Effect.Success<ReturnType<typeof validateDirectoryAccessPath>>;
const reject = (reason: RootFailure) => Effect.fail({ reason } as const);

const checkNoProjectOverlap = Effect.fn("PersonalReadRoot.checkProjects")(function* (root: string) {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const sql = yield* SqlClient.SqlClient;
  const exclusion = (value: string) =>
    platform === "win32"
      ? value.replaceAll("/", path.sep).toLowerCase()
      : platform === "darwin"
        ? value.normalize("NFC").toLowerCase()
        : value;
  const target = exclusion(root);
  const projects = yield* sql<{ root: string }>`
    SELECT workspace_root AS root FROM exodus_projects WHERE deleted_at IS NULL LIMIT 1001
  `.pipe(Effect.mapError(() => ({ reason: "unavailable" }) as const));
  if (projects.length > 1000) return yield* reject("unavailable");
  for (const project of projects) {
    if (!path.isAbsolute(project.root)) return yield* reject("unavailable");
    const other = yield* canonicalStatePath(project.root).pipe(
      Effect.mapError(() => ({ reason: "unavailable" }) as const),
    );
    for (const candidate of [exclusion(project.root), exclusion(other)]) {
      if (isPathWithin(path, target, candidate) || isPathWithin(path, candidate, target)) {
        return yield* reject("overlap");
      }
    }
  }
});

export const verifyPersonalReadRoot = Effect.fn("PersonalReadRoot.verify")(function* (
  rawPath: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs
    .realPath(yield* HostProcess.HomeDirectory)
    .pipe(Effect.mapError(() => ({ reason: "unavailable" }) as const));
  const identity = yield* validateDirectoryAccessPath(rawPath).pipe(
    Effect.mapError(
      (error) =>
        ({
          reason: error.code === "permission_denied" ? "protected" : "unavailable",
        }) as const,
    ),
  );
  if (home === identity.realPath || !isPathWithin(path, home, identity.realPath)) {
    return yield* reject("outside_home");
  }
  if (isExcludedPersonalReadRelativePath(path.relative(home, identity.realPath))) {
    return yield* reject("protected");
  }
  yield* checkNoProjectOverlap(identity.realPath);
  return identity;
});

export const matchesPersonalRootIdentity = (a: PersonalRootIdentity, b: PersonalRootIdentity) =>
  a.realPath === b.realPath &&
  a.device === b.device &&
  a.inode === b.inode &&
  a.birthtime === b.birthtime;
