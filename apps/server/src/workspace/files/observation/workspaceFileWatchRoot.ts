// @effect-diagnostics nodeBuiltinImport:off -- watch roots are verified on this Host.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { WorkspaceFileWatchFailure } from "@exodus/contracts/observation";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isDeniedWatchRoot, type CanonicalWorkspaceFileConfig } from "./workspaceFileSource.ts";

export class WorkspaceFileWatchRejected extends Schema.TaggedError<WorkspaceFileWatchRejected>()(
  "WorkspaceFileWatchRejected",
  { detail: Schema.String, reason: WorkspaceFileWatchFailure },
) {}

const decodeStoredJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));
const realPath = (candidate: string) => NodeFSP.realpath(candidate).catch(() => undefined);
const within = (root: string, candidate: string) => {
  const relative = NodePath.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
};

const readProjectRoots = Effect.fn("WorkspaceFileWatch.readProjectRoots")(function* (
  projectId: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ workspaceRoot: string; trackedFolders: string | null }>`
    SELECT workspace_root AS workspaceRoot, tracked_folders_json AS trackedFolders
    FROM projection_projects
    WHERE deleted_at IS NULL
      ${projectId === undefined ? sql`` : sql`AND project_id = ${projectId}`}
  `;
});

export const resolveWorkspaceFileWatchRoot = Effect.fn("WorkspaceFileWatch.resolveRoot")(function* (
  config: CanonicalWorkspaceFileConfig,
  subscriptionProjectId: ProjectId | null,
  forPreview = false,
) {
  if (
    config.projectId !== undefined &&
    subscriptionProjectId !== null &&
    config.projectId !== subscriptionProjectId
  ) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "not_authorized",
      detail: "The file subscription project does not match its watch configuration",
    });
  }
  const rows = yield* readProjectRoots(config.projectId ?? subscriptionProjectId ?? undefined);
  const home = NodeOS.homedir();
  const denied = (candidate: string) =>
    candidate === NodePath.parse(candidate).root ||
    isDeniedWatchRoot(candidate, home, NodePath.sep);
  const authorized: string[] = [];
  const notedRoots = new Set<string>();
  for (const row of rows) {
    const track = Effect.fnUntraced(function* (directory: string) {
      const named = NodePath.resolve(directory);
      if (denied(named)) return;
      const real = yield* Effect.promise(() => realPath(directory));
      if (real !== undefined && denied(real)) return;
      notedRoots.add(named);
      if (real !== undefined) {
        authorized.push(real);
        notedRoots.add(real);
      }
    });
    yield* track(row.workspaceRoot);
    if (row.trackedFolders === null) continue;
    const parsed = Option.getOrUndefined(decodeStoredJson(row.trackedFolders));
    if (!Array.isArray(parsed)) continue;
    for (const folder of parsed) {
      if (typeof folder !== "object" || folder === null || !("path" in folder)) continue;
      const folderPath = (folder as { readonly path?: unknown }).path;
      if (typeof folderPath === "string") yield* track(folderPath);
    }
  }
  const requested = config.directory ?? rows[0]?.workspaceRoot;
  if (requested === undefined) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "directory_unavailable",
      detail: "The file subscription does not name a registered project or managed directory",
    });
  }
  const named = NodePath.resolve(requested);
  // A user-entered path outside the known set must not disclose even existence.
  if (
    forPreview &&
    (!NodePath.isAbsolute(requested) ||
      denied(named) ||
      ![...notedRoots].some((root) => within(root, named)))
  ) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "not_authorized",
      detail: "The watch directory is outside the authorized workspace set",
    });
  }
  notedRoots.add(named);
  const real = yield* Effect.promise(() => realPath(requested));
  if (real === undefined) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "directory_unavailable",
      detail: "The watch directory does not exist",
    });
  }
  notedRoots.add(real);
  if (denied(real)) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "not_authorized",
      detail: "The watch directory is outside the authorized workspace set",
    });
  }
  if (!authorized.some((root) => within(root, real))) {
    return yield* new WorkspaceFileWatchRejected({
      reason: "not_authorized",
      detail: "The watch directory is not a registered project or managed workspace",
    });
  }
  return { root: real, roots: notedRoots };
});
