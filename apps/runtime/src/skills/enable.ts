import { ErrorCode } from "@exodus/contracts";
import { skillError } from "./errors.js";
import type { SkillRegistry } from "./registry.js";
import type { LoadedSkill } from "./types.js";

/**
 * Resolve skills that an agent revision has explicitly enabled (009).
 * Enable ≠ privilege expansion; missing ids fail loudly (no silent skip).
 */
export function resolveEnabledSkills(
  enabledSkillIds: readonly string[],
  registry: SkillRegistry,
): LoadedSkill[] {
  const out: LoadedSkill[] = [];
  for (const id of enabledSkillIds) {
    const skill = registry.get(id);
    if (!skill) {
      throw skillError(
        "not_enabled",
        ErrorCode.NOT_FOUND,
        `enabled skill id not present in local catalog: ${id}`,
      );
    }
    out.push(skill);
  }
  return out;
}

/**
 * Whether a skill id is selected on the given enabled list.
 * Catalog presence alone never implies enabled.
 */
export function isSkillEnabled(
  skillId: string,
  enabledSkillIds: readonly string[],
): boolean {
  return enabledSkillIds.includes(skillId);
}

/**
 * Installing / discovering a skill must not mutate the enabled list.
 * Pure helper used by tests and callers — returns a copy unchanged by catalog.
 */
export function enabledIdsAfterInstall(
  previousEnabled: readonly string[],
  _installedSkillId: string,
): string[] {
  return [...previousEnabled];
}
