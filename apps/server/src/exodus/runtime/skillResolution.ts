import type { ProjectId } from "@exodus/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type { ExecutionSnapshot, SkillId } from "@exodus/contracts/exodus";

import type { DiscoveredBotSkill } from "../bots/botSkills.ts";
import { resolveBotSkills } from "../bots/botSkills.ts";

export type CatalogSkill = {
  readonly id: SkillId;
  readonly name: string;
  readonly path: string;
  readonly projectId: ProjectId | null;
  readonly enabled: boolean;
};

export function catalogSkillsFromDiscovered(
  discovered: ReadonlyArray<DiscoveredBotSkill>,
  targetProjectId: ProjectId | null = null,
): ReadonlyArray<CatalogSkill> {
  const { entries } = resolveBotSkills({
    discovered,
    configs: [],
    targetProjectId,
  });
  return entries
    .filter((entry) => entry.shadowedBy === null)
    .map((entry) => ({
      id: entry.skillId,
      name: entry.name,
      path: entry.path,
      projectId: entry.projectId,
      enabled: entry.providerEnabled,
    }));
}

export function mergeDiscoveredWithCatalog(
  discovered: ReadonlyArray<DiscoveredBotSkill>,
  catalog: ReadonlyArray<CatalogSkill>,
): ReadonlyArray<DiscoveredBotSkill> {
  const knownPaths = new Set(discovered.map((skill) => `${skill.projectId ?? ""}:${skill.path}`));
  const extra: Array<DiscoveredBotSkill> = [];
  for (const skill of catalog) {
    const key = `${skill.projectId ?? ""}:${skill.path}`;
    if (knownPaths.has(key)) continue;
    knownPaths.add(key);
    extra.push({
      skillId: skill.id,
      name: skill.name,
      scope: skill.projectId === null ? "pi_global" : "project",
      projectId: skill.projectId,
      path: skill.path,
      providerEnabled: skill.enabled,
    });
  }
  return extra.length === 0 ? discovered : [...discovered, ...extra];
}

export class ExecutionSkillCatalog extends Context.Reference<ReadonlyArray<CatalogSkill>>(
  "@exodus/server/exodus/runtime/ExecutionSkillCatalog",
  { defaultValue: () => [] },
) {}

export const resolveExecutionSkills = Effect.fn("ExodusExecution.resolveSkills")(function* (
  snapshot: Pick<ExecutionSnapshot, "projectId" | "allowedSkillIds">,
  // Trusted Pi discovery in native precedence order. Null marks global entries.
  catalog: ReadonlyArray<CatalogSkill>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const allowedIds = new Set(snapshot.allowedSkillIds);
  const seenNames = new Set<string>();
  const selected = catalog.filter((skill) => {
    if (skill.projectId !== null && skill.projectId !== snapshot.projectId) return false;
    if (seenNames.has(skill.name)) return false;
    seenNames.add(skill.name);
    return skill.enabled && allowedIds.has(skill.id) && path.isAbsolute(skill.path);
  });

  const files = yield* Effect.forEach(selected, (skill) =>
    Effect.gen(function* () {
      const file = yield* fs.realPath(skill.path);
      // Pi recurses into directories given to --skill.
      if (path.extname(file).toLowerCase() !== ".md" || (yield* fs.stat(file)).type !== "File") {
        return Option.none();
      }
      return Option.some({ id: skill.id, name: skill.name, path: file });
    }).pipe(Effect.orElseSucceed(Option.none)),
  );
  return files.flatMap((file) => (Option.isSome(file) ? [file.value] : []));
});
