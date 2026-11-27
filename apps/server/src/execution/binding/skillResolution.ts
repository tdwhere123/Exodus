import { AvailableSkillEntry } from "@exodus/contracts/bot";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { ExecutionSnapshot, SkillId } from "@exodus/contracts/execution";

import {
  type DiscoveredBotSkill,
  discoveredSkillsFromProviders,
  readBotSkillCatalog,
  resolveBotSkills,
} from "@exodus/shared/exodusSkills";
import type { ProviderInstanceRegistry } from "../provider/registry/ProviderInstanceRegistry.ts";

export class ExecutionSkillDiscoveryError extends Schema.TaggedError<
  ExecutionSkillDiscoveryError,
  { readonly brand: unique symbol }
>()("ExecutionSkillDiscoveryError", {
  cwd: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Failed to discover execution skills for ${this.cwd}.`;
  }
}

export type CatalogSkill = {
  readonly id: SkillId;
  readonly name: string;
  readonly path: string;
  readonly projectId: ProjectId | null;
  readonly enabled: boolean;
};

const decodeCatalogEntry = Schema.decodeUnknownSync(AvailableSkillEntry);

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
    .map((item) => decodeCatalogEntry(item))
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
  "@exodus/server/execution/binding/skillResolution/ExecutionSkillCatalog",
  { defaultValue: () => [] },
) {}

export const discoverExecutionSkills = Effect.fn("ExodusExecution.discoverSkills")(function* (
  instance: ProviderInstance | undefined,
  projectId: ProjectId | null,
  cwd: string,
) {
  if (instance?.driverKind !== "pi" || !instance.enabled) return [];
  const machine = yield* instance.snapshot.getSnapshot;
  const nowMs = yield* Clock.currentTimeMillis;
  const globalCatalog = readBotSkillCatalog(machine, null, null, nowMs);
  if (globalCatalog.freshness === "unloaded" || globalCatalog.freshness === "load_failed") {
    return yield* new ExecutionSkillDiscoveryError({
      cwd,
      projectId,
      cause: `Global Pi skill catalog is ${globalCatalog.freshness}.`,
    });
  }
  const global = globalCatalog.discovered.filter((skill) => skill.scope === "pi_global");
  if (projectId === null) return global;
  if (instance.snapshotForCwd === undefined) {
    if (machine.workspaceSnapshots === undefined) return global;
    const projectCatalog = readBotSkillCatalog(machine, projectId, cwd, nowMs);
    if (projectCatalog.freshness === "unloaded" || projectCatalog.freshness === "load_failed") {
      return yield* new ExecutionSkillDiscoveryError({
        cwd,
        projectId,
        cause: `Workspace Pi skill catalog is ${projectCatalog.freshness}.`,
      });
    }
    return [
      ...new Map(
        [...global, ...projectCatalog.discovered].map((skill) => [skill.path, skill]),
      ).values(),
    ];
  }
  const workspace = yield* instance.snapshotForCwd(cwd).pipe(
    Effect.tapError((cause) => Effect.logWarning("Pi workspace skill discovery failed", cause)),
    Effect.mapError((cause) => new ExecutionSkillDiscoveryError({ cwd, projectId, cause })),
  );
  // snapshotForCwd returns the scan on the top-level provider; attach cwd and preserve shadowed globals.
  const discovered = discoveredSkillsFromProviders(
    [
      {
        ...workspace,
        workspaceSnapshots: [
          {
            cwd,
            checkedAt: workspace.checkedAt,
            skills: workspace.skills,
            slashCommands: workspace.slashCommands,
          },
        ],
      },
    ],
    projectId,
    cwd,
  );
  return [...new Map([...global, ...discovered].map((skill) => [skill.path, skill])).values()];
});

export const resolveFrozenExecutionSkills = Effect.fn("ExodusExecution.resolveFrozenSkills")(
  function* (
    snapshot: ExecutionSnapshot | undefined,
    catalog: ReadonlyArray<CatalogSkill>,
    instances: ProviderInstanceRegistry["Service"] | undefined,
  ) {
    if (snapshot === undefined || snapshot.allowedSkillIds.length === 0) return [];
    const expectedIds = new Set(snapshot.allowedSkillIds);
    const resolved = yield* Effect.gen(function* () {
      if (catalog.length > 0) return yield* resolveExecutionSkills(snapshot, catalog);
      const instance = yield* (
        instances?.getInstance(snapshot.modelSelection.instanceId) ?? Effect.undefined
      );
      if (instance?.driverKind !== "pi" || !instance.enabled) {
        return yield* new ExecutionSkillDiscoveryError({
          cwd: snapshot.workspaceIdentity.cwd,
          projectId: snapshot.projectId,
          cause: `Provider instance ${snapshot.modelSelection.instanceId} is unavailable for skill resolution.`,
        });
      }
      const discovered = yield* discoverExecutionSkills(
        instance,
        snapshot.projectId,
        snapshot.workspaceIdentity.cwd,
      );
      return yield* resolveExecutionSkills(
        snapshot,
        catalogSkillsFromDiscovered(discovered, snapshot.projectId),
      );
    });
    if (resolved.length < expectedIds.size) {
      return yield* new ExecutionSkillDiscoveryError({
        cwd: snapshot.workspaceIdentity.cwd,
        projectId: snapshot.projectId,
        cause: `Resolved ${resolved.length} of ${expectedIds.size} frozen execution skill(s) for snapshot ${snapshot.snapshotId}.`,
      });
    }
    return resolved;
  },
);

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
