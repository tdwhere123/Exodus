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
  isManagedSkill,
  type DiscoveredBotSkill,
  readBotSkillCatalog,
  resolveBotSkills,
} from "@exodus/shared/exodusSkills";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { ManagedSkillFileToolName } from "../../access/tool-policy/toolCatalog.ts";
import {
  managedPiPackagesSupported,
  managedSkillsSupported,
  readNativePackage,
  parseSkillDocument,
  skillFilesJson,
} from "../../host/settings/managedSkillPackages.ts";
import { doItEntry } from "../provider/host/doItEntry.ts";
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
  readonly piPackage?: {
    readonly extension: string;
    readonly prompts: readonly string[];
    readonly adopt: Effect.Effect<void, never, Scope.Scope>;
  };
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
  const projectCatalog = readBotSkillCatalog(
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
    projectId,
    cwd,
    nowMs,
  );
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
});

export const resolveFrozenExecutionSkills = Effect.fn("ExodusExecution.resolveFrozenSkills")(
  function* (
    snapshot: ExecutionSnapshot | undefined,
    catalog: ReadonlyArray<CatalogSkill>,
    instances: ProviderInstanceRegistry["Service"] | undefined,
    resolveManaged?: Effect.Success<ReturnType<typeof makeManagedSkillFiles>>,
  ) {
    if (snapshot === undefined || snapshot.allowedSkillIds.length === 0) return [];
    const expectedIds = new Set(snapshot.allowedSkillIds);
    const stagedManaged: Array<CatalogSkill> = [];
    const releaseStaged = () =>
      Effect.forEach(
        stagedManaged,
        (item) => (item.piPackage ? Effect.scoped(item.piPackage.adopt) : Effect.void),
        { discard: true },
      );
    const resolve = Effect.fn("ExodusExecution.overlayManaged")(function* (
      native: ReadonlyArray<CatalogSkill>,
    ) {
      if (!snapshot.allowedSkillIds.some(isManagedSkill))
        return yield* resolveExecutionSkills(snapshot, native);
      const managed = yield* (resolveManaged?.(snapshot) ?? Effect.succeed([])).pipe(
        Effect.mapError(
          () =>
            new ExecutionSkillDiscoveryError({
              cwd: snapshot.workspaceIdentity.cwd,
              projectId: snapshot.projectId,
              cause: "Managed skill unavailable for this Bot.",
            }),
        ),
      );
      stagedManaged.push(...managed);
      const selected = yield* resolveExecutionSkills(snapshot, [
        ...native.filter((item) => !isManagedSkill(item.id)),
        ...managed,
      ]);
      // A package is one grant. A shadowed or missing child must never
      // turn partial adoption into a successful package activation.
      if (
        managed.some(
          (item) => !selected.some((skill) => skill.id === item.id && skill.path === item.path),
        )
      ) {
        yield* releaseStaged();
        return yield* new ExecutionSkillDiscoveryError({
          cwd: snapshot.workspaceIdentity.cwd,
          projectId: snapshot.projectId,
          cause: "Managed package paths unavailable or shadowed.",
        });
      }
      return selected;
    });
    const resolved = yield* Effect.gen(function* () {
      if (catalog.length > 0) return yield* resolve(catalog);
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
      return yield* resolve(catalogSkillsFromDiscovered(discovered, snapshot.projectId));
    });
    if (new Set(resolved.map((skill) => skill.id)).size !== expectedIds.size) {
      yield* releaseStaged();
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
      return Option.some({
        id: skill.id,
        name: skill.name,
        path: file,
        ...(skill.piPackage ? { piPackage: skill.piPackage } : {}),
      });
    }).pipe(Effect.orElseSucceed(Option.none)),
  );
  return files.flatMap((file) => (Option.isSome(file) ? [file.value] : []));
});

interface GrantedSkill {
  readonly skillId: SkillId;
  readonly name: string;
  readonly document: string;
  readonly digest: string;
  readonly filesJson: string | null;
  readonly nativeJson: string | null;
  readonly worker: number;
  readonly grantVersion: number;
}

const invalid = { _tag: "target_invalidated" } as const;
const decodeFiles = Schema.decodeUnknownEffect(skillFilesJson);
const grantedRows = Effect.fn("ManagedSkills.grantedRows")(function* (
  sql: SqlClient.SqlClient | undefined,
  snapshot: ExecutionSnapshot,
  mode: "read" | "validate",
  digest?: string,
) {
  const ids = [...new Set(snapshot.allowedSkillIds.filter(isManagedSkill))];
  if (!ids.length) return [];
  if (!sql || !(yield* managedSkillsSupported)) return yield* Effect.fail(invalid);
  const allowNative = yield* managedPiPackagesSupported;
  // Validate every frozen grant, but fetch resource bytes only for the requested digest.
  const content = digest === undefined ? sql`p` : sql`requested`;
  const rows = yield* sql<GrantedSkill>`
    SELECT p.skill_id AS skillId, c.version AS grantVersion
      ${mode === "read" ? sql`,p.name,p.digest,${content}.document,${content}.files_json AS filesJson,${content}.native_package AS nativeJson,b.kind='ephemeral_worker' AS worker` : sql``}
    FROM exodus_execution_bindings b
    JOIN exodus_bot_skill_configs c ON c.bot_id = b.bot_id AND c.enabled = 1
    JOIN exodus_managed_skills p ON p.skill_id = c.skill_id AND p.enabled = 1
    ${digest === undefined ? sql`` : sql`LEFT JOIN exodus_managed_skills requested ON requested.skill_id = p.skill_id AND requested.digest = ${digest}`}
    WHERE b.binding_id = ${snapshot.bindingId} AND b.generation = ${snapshot.bindingGeneration}
      AND b.conversation_id IS ${snapshot.conversationId} AND b.project_id IS ${snapshot.projectId}
      AND b.thread_id = ${snapshot.t3ThreadId} AND b.status = 'valid'
      AND (b.kind <> 'ephemeral_worker' OR ${snapshot.origin?.kind === "bot" ? sql`c.delegated_workers=1` : sql`c.automation=1`})
      ${allowNative ? sql`` : sql`AND p.native_package IS NULL`}
      AND p.skill_id IN ${sql.in(ids)} ORDER BY p.skill_id
  `;
  if (rows.length !== ids.length) return yield* Effect.fail(invalid);
  if (rows.some((row) => snapshot.managedSkillVersions?.[row.skillId] !== row.grantVersion))
    return yield* Effect.fail(invalid);
  if (digest === undefined) return rows;
  const matched = rows.filter((row) => row.digest === digest);
  return matched.length === 1 ? matched : yield* Effect.fail(invalid);
});

export const checkManagedSkillGrants = Effect.fn("ManagedSkills.checkGrants")(function* (
  snapshot: ExecutionSnapshot,
) {
  return yield* grantedRows(yield* SqlClient.SqlClient, snapshot, "validate").pipe(
    Effect.as(true),
    Effect.catchTags({ target_invalidated: () => Effect.succeed(false) }),
  );
});

const grantedPackages = Effect.fn("ManagedSkills.grantedPackages")(function* (
  sql: SqlClient.SqlClient | undefined,
  snapshot: ExecutionSnapshot,
  digest?: string,
) {
  const rows = yield* grantedRows(sql, snapshot, "read", digest);
  return yield* Effect.forEach(rows, (row) =>
    Effect.gen(function* () {
      const resources =
        row.filesJson === null
          ? undefined
          : yield* decodeFiles(row.filesJson).pipe(Effect.mapError(() => invalid));
      const doc = yield* parseSkillDocument(row.document, resources);
      const native =
        row.nativeJson === null
          ? undefined
          : yield* readNativePackage(row.nativeJson, row.digest).pipe(
              Effect.mapError(() => invalid),
            );
      if (
        (native ? native.document !== row.document : doc.digest !== row.digest) ||
        doc.name !== row.name
      )
        return yield* Effect.fail(invalid);
      return { skillId: row.skillId, doc, resources, native, worker: row.worker === 1 };
    }),
  );
});

export const readManagedSkillFile = Effect.fn("ManagedSkills.readFile")(function* (
  sql: SqlClient.SqlClient,
  snapshot: ExecutionSnapshot,
  digest: string,
  path: string,
) {
  const [pkg] = yield* grantedPackages(sql, snapshot, digest);
  const resource = (
    pkg?.native?.files.filter((file) => file.path.startsWith("skills/")) ?? pkg?.resources
  )?.find((file) => file.path === path);
  if (!resource) return yield* Effect.fail(invalid);
  return resource.contents;
});

function safeNativePackagePath(path: Path.Path, tree: string, relative: string): string | null {
  if (
    !relative ||
    relative.includes("\0") ||
    relative.includes("\\") ||
    relative.startsWith("/") ||
    relative === "entry.ts"
  ) {
    return null;
  }
  const parts = relative.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  const resolved = path.resolve(tree, ...parts);
  const rel = path.relative(tree, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return resolved;
}

// Pi accepts individual files only. A private directory exists only for the lifetime of this
// Host, and only if a granted skill is actually used. No caller can supply a filesystem path.
export const makeManagedSkillFiles = Effect.fn("ManagedSkills.files")(function* (
  sql: SqlClient.SqlClient | undefined,
) {
  const scope = yield* Effect.scope;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = yield* Semaphore.make(1);
  const directory = yield* Effect.cached(
    Effect.suspend(() =>
      fs
        .makeTempDirectoryScoped({ prefix: "exodus-skills-" })
        .pipe(Scope.provide(scope), Effect.flatMap(fs.realPath)),
    ),
  );
  return Effect.fn("ManagedSkills.resolveGranted")(function* (snapshot: ExecutionSnapshot) {
    const rows = yield* grantedPackages(sql, snapshot);
    if (!rows.length) return [];
    const root = yield* directory;
    const groups = yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const { doc, resources } = row;
        if (row.native) {
          const native = row.native;
          // Never reuse a mutable checkout. Each authorized execution gets a new private tree.
          // Until the bridge adopts the tree, even a successful early return owns cleanup.
          let owner: "permit" | "session" | "closed" = "permit";
          const remove = (directory: string) =>
            fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie);
          const tree = yield* Effect.acquireRelease(
            fs.makeTempDirectory({ directory: root, prefix: "pi-" }),
            (directory) => {
              if (owner !== "permit") return Effect.void;
              owner = "closed";
              return remove(directory);
            },
          );
          const adopt = Effect.uninterruptible(
            Effect.gen(function* () {
              if (owner !== "permit") return yield* Effect.die("Native package no longer pending");
              owner = "session";
              yield* Effect.addFinalizer(() => remove(tree));
            }),
          );
          const skillNames = native.components.skills;
          if (
            !skillNames.includes(doc.name) ||
            new Set(skillNames).size !== skillNames.length ||
            skillNames.some(
              (name) => safeNativePackagePath(path, tree, `skills/${name}/SKILL.md`) === null,
            )
          ) {
            return yield* Effect.fail(invalid);
          }
          const prompts: string[] = [];
          for (const prompt of native.components.prompts) {
            const filename = safeNativePackagePath(path, tree, prompt);
            if (filename === null) return yield* Effect.fail(invalid);
            prompts.push(filename);
          }
          for (const file of native.files) {
            const filename = safeNativePackagePath(path, tree, file.path);
            if (filename === null) return yield* Effect.fail(invalid);
            yield* fs.makeDirectory(path.dirname(filename), { recursive: true, mode: 0o700 });
            yield* fs.writeFileString(filename, file.contents, { flag: "wx", mode: 0o400 });
          }
          const extension = path.join(tree, "entry.ts");
          yield* fs.writeFileString(extension, doItEntry(row.worker), { flag: "wx", mode: 0o400 });
          return skillNames.map((name) => ({
            id: row.skillId,
            name,
            path: path.join(tree, "skills", name, "SKILL.md"),
            projectId: null,
            enabled: true,
            ...(name === doc.name
              ? {
                  piPackage: {
                    extension,
                    adopt,
                    prompts,
                  },
                }
              : {}),
          }));
        }
        const markdown = resources
          ? doc.markdown +
            `\n\nRead-only text via ${ManagedSkillFileToolName}. Never execute package scripts.\nDigest: ` +
            doc.digest +
            "\nPaths:\n" +
            resources
              .map((resource) => resource.path)
              .sort()
              .join("\n")
          : doc.markdown;
        // Pi can read beside a skill on Linux. Never share that directory across grants.
        const folder = path.join(root, doc.digest);
        const file = path.join(folder, "SKILL.md");
        yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (!(yield* fs.exists(folder))) {
              yield* fs.makeDirectory(folder, { mode: 0o700 });
              yield* fs.writeFileString(file, markdown, { flag: "wx", mode: 0o600 });
            } else if (
              (yield* fs.realPath(file)) !== file ||
              (yield* fs.readFileString(file)) !== markdown
            ) {
              return yield* Effect.fail(invalid);
            }
          }),
        );
        return [{ id: row.skillId, name: doc.name, path: file, projectId: null, enabled: true }];
      }),
    );
    return groups.flat();
  });
});
