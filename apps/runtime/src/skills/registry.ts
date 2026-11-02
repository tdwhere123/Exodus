import { ErrorCode } from "@exodus/contracts";
import { skillError } from "./errors.js";
import { loadSkillFromDirectory, type LoadSkillOptions } from "./load.js";
import type { LoadedSkill } from "./types.js";

/**
 * In-memory catalog of loaded local skills.
 * Installing into the catalog never writes enabledSkillIds (009 semantics).
 */
export type SkillRegistry = {
  /** Load (or reload) a skill directory into the catalog. Returns the loaded package. */
  installFromDirectory(opts: LoadSkillOptions): LoadedSkill;
  get(skillId: string): LoadedSkill | undefined;
  list(): LoadedSkill[];
  /** Re-read from the skill's recorded directory; updates catalog to latest hash. */
  reload(skillId: string, allowedRoots: readonly string[]): LoadedSkill;
};

export function createSkillRegistry(): SkillRegistry {
  const byId = new Map<string, LoadedSkill>();
  /** Remember install directory so reload can re-read disk. */
  const dirs = new Map<string, string>();

  return {
    installFromDirectory(opts) {
      const loaded = loadSkillFromDirectory(opts);
      byId.set(loaded.id, loaded);
      dirs.set(loaded.id, loaded.directory);
      return loaded;
    },
    get(skillId) {
      return byId.get(skillId);
    },
    list() {
      return [...byId.values()];
    },
    reload(skillId, allowedRoots) {
      const dir = dirs.get(skillId);
      if (!dir) {
        throw skillError(
          "not_found",
          ErrorCode.NOT_FOUND,
          `skill not in registry: ${skillId}`,
        );
      }
      const loaded = loadSkillFromDirectory({ skillDirectory: dir, allowedRoots });
      if (loaded.id !== skillId) {
        // Directory frontmatter renamed id — replace under new id, drop old.
        byId.delete(skillId);
        dirs.delete(skillId);
      }
      byId.set(loaded.id, loaded);
      dirs.set(loaded.id, loaded.directory);
      return loaded;
    },
  };
}
