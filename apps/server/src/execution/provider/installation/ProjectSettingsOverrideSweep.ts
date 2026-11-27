import * as NodeUtil from "node:util";

import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProjectSettingsOverrides } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";

import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import * as Settings from "../../../host/settings/serverSettings.ts";

export function deletedProjectOverridePatch(entry: ProjectSettingsOverrides | undefined) {
  // Keep cleanup policy for deleted threads; omitting providerInstances would preserve obsolete references in the merge.
  return entry?.worktreeCleanup !== undefined
    ? { worktreeCleanup: entry.worktreeCleanup, providerInstances: {} }
    : null;
}

export function makeClearDeletedProjectOverrides(
  serverSettings: Pick<Settings.ServerSettingsService["Service"], "getSettings" | "updateSettings">,
) {
  // Best-effort cleanup releases disabled instances kept alive by overrides.
  return Effect.fn("ProjectService.clearProjectSettingsOverrides")((projectId: ProjectId) =>
    serverSettings.getSettings.pipe(
      Effect.flatMap(({ projectSettingsOverrides }) =>
        serverSettings.updateSettings({
          projectSettingsOverrides: {
            [projectId]: deletedProjectOverridePatch(projectSettingsOverrides[projectId]),
          },
        }),
      ),
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logWarning(
          `Failed to clear settings overrides for deleted project ${projectId}.`,
          cause,
        ),
      ),
    ),
  );
}

export const sweep = Effect.gen(function* () {
  const serverSettings = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;

  const settings = yield* serverSettings.getSettings;
  const projects = yield* projectStore.list({ includeDeleted: true });
  const projectsById = new Map<string, ProjectStore.ProjectRow>(
    projects.map((project) => [project.projectId, project]),
  );

  const overrides = Object.entries(settings.projectSettingsOverrides).flatMap(
    ([projectId, entry]) => {
      const project = projectsById.get(projectId);
      if (project?.deletedAt === null) return [];
      const patch = project ? deletedProjectOverridePatch(entry) : null;
      if (NodeUtil.isDeepStrictEqual(entry, patch)) return [];
      return [[projectId, patch] as const];
    },
  );
  if (overrides.length === 0) return;

  yield* serverSettings.updateSettings({
    projectSettingsOverrides: Object.fromEntries(overrides),
  });
}).pipe(
  Effect.asVoid,
  Effect.catchCause((cause) =>
    Effect.logWarning("Failed to sweep orphaned project settings overrides.", cause),
  ),
);
