import { ErrorCode } from "@exodus/contracts";
import { skillError } from "./errors.js";
import type { SkillRegistry } from "./registry.js";
import type { AttemptSkillPin, LoadedSkill } from "./types.js";

/**
 * Pin selected skill versions for an active Attempt.
 * Disk / catalog hot updates change the "latest" view but must not replace
 * the snapshot bound to an active Attempt.
 */
export type AttemptSkillPinStore = {
  pinFromRegistry(
    attemptId: string,
    skillIds: readonly string[],
    registry: SkillRegistry,
  ): AttemptSkillPin[];
  getPinned(attemptId: string, skillId: string): AttemptSkillPin | undefined;
  listPinned(attemptId: string): AttemptSkillPin[];
  /**
   * Resolve skill content for an Attempt — always the pinned snapshot.
   * Ignores later registry reloads with different hashes.
   */
  resolveForAttempt(attemptId: string, skillId: string): LoadedSkill;
  clearAttempt(attemptId: string): void;
};

export function createAttemptSkillPinStore(): AttemptSkillPinStore {
  /** attemptId → skillId → pin */
  const pins = new Map<string, Map<string, AttemptSkillPin>>();

  function attemptMap(attemptId: string): Map<string, AttemptSkillPin> {
    let m = pins.get(attemptId);
    if (!m) {
      m = new Map();
      pins.set(attemptId, m);
    }
    return m;
  }

  return {
    pinFromRegistry(attemptId, skillIds, registry) {
      const m = attemptMap(attemptId);
      const created: AttemptSkillPin[] = [];
      const at = new Date().toISOString();
      for (const skillId of skillIds) {
        const skill = registry.get(skillId);
        if (!skill) {
          throw skillError(
            "not_found",
            ErrorCode.NOT_FOUND,
            `cannot pin missing skill: ${skillId}`,
          );
        }
        const pin: AttemptSkillPin = {
          attemptId,
          skillId,
          contentHash: skill.contentHash,
          snapshot: skill,
          pinnedAt: at,
        };
        m.set(skillId, pin);
        created.push(pin);
      }
      return created;
    },
    getPinned(attemptId, skillId) {
      return pins.get(attemptId)?.get(skillId);
    },
    listPinned(attemptId) {
      const m = pins.get(attemptId);
      return m ? [...m.values()] : [];
    },
    resolveForAttempt(attemptId, skillId) {
      const pin = pins.get(attemptId)?.get(skillId);
      if (!pin) {
        throw skillError(
          "not_pinned",
          ErrorCode.NOT_FOUND,
          `skill ${skillId} is not pinned for attempt ${attemptId}`,
        );
      }
      return pin.snapshot;
    },
    clearAttempt(attemptId) {
      pins.delete(attemptId);
    },
  };
}

/**
 * Compare latest registry hash vs an Attempt pin.
 * Returns true when disk/catalog advanced and a *next* Attempt would see a new version.
 */
export function catalogHashDivergedFromPin(
  pin: AttemptSkillPin,
  registry: SkillRegistry,
): boolean {
  const latest = registry.get(pin.skillId);
  if (!latest) return true;
  return latest.contentHash !== pin.contentHash;
}
