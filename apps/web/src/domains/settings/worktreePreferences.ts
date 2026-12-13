import type {
  ServerSettings,
  ServerSettingsPatch,
  WorktreeCleanupRules,
} from "@exodus/contracts/host";
import { resolveWorktreeCleanup } from "@exodus/shared/projectSettings";

type WorktreeField =
  | "worktreesDirectory"
  | "defaultAutoPull"
  | "newWorktreesStartFromOrigin"
  | "worktreeSubmodules"
  | "defaultThreadEnvMode";

export type WorktreeDefaultsPatch = Pick<ServerSettingsPatch, WorktreeField | "worktreeCleanup">;
export type WorktreeDefaults = Pick<ServerSettings, WorktreeField> & {
  readonly cleanupMode: NonNullable<ServerSettings["worktreeCleanup"]>["mode"] | "inherit";
  readonly cleanupRules: WorktreeCleanupRules;
};

export function worktreeDefaultsFromHost(settings: ServerSettings): WorktreeDefaults {
  return {
    worktreesDirectory: settings.worktreesDirectory,
    defaultAutoPull: settings.defaultAutoPull,
    newWorktreesStartFromOrigin: settings.newWorktreesStartFromOrigin,
    worktreeSubmodules: settings.worktreeSubmodules,
    defaultThreadEnvMode: settings.defaultThreadEnvMode,
    cleanupMode: settings.worktreeCleanup?.mode ?? "inherit",
    cleanupRules: resolveWorktreeCleanup(settings, null),
  };
}
