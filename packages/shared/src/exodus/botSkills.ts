import { PI_DRIVER_KIND, type SkillId } from "@exodus/contracts/execution";
import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";
import {
  isProviderWorkspaceSnapshotCurrent,
  type ServerProvider,
  type ServerProviderSkill,
} from "@exodus/contracts/host";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import {
  deriveBotSkillId,
  type AvailableSkillEntry,
  type BotSkillConfig,
  type ManagedSkillPackage,
  type ManagedSkillFiles,
  type PiPackageFiles,
  type BotSkillScope,
} from "@exodus/contracts/bot";

export interface DiscoveredBotSkill {
  readonly skillId?: SkillId;
  readonly name: string;
  readonly scope: BotSkillScope;
  readonly projectId: ProjectId | null;
  readonly path: string;
  readonly description?: string;
  readonly displayName?: string;
  readonly shortDescription?: string;
  readonly userInvocable?: boolean;
  readonly providerEnabled?: boolean;
}

export const isManagedSkill = (id: SkillId) => id.startsWith("managed:");

// Native hooks have Node and shell access. Only the exact reviewed runtime files
// can be used, irrespective of what a package calls itself or declares in pi.
export function reviewedPiPackage(files: PiPackageFiles) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const bytes = new TextEncoder().encode(
    JSON.stringify(sorted.map(({ path, contents }) => [path, contents])),
  );
  const digest = Hex.encode(sha256(bytes));
  if (digest !== "a21c45824287b7c3ee58a3358e3c63b358cb7b40c55ca1ce25f214b1d0129693")
    throw new Error("Unreviewed Pi package");
  const paths = sorted.map((item) => item.path);
  const components = {
    name: "@tdwhere/do-it-pi",
    skills: paths.filter((path) => path.endsWith("/SKILL.md")).map((path) => path.split("/")[1]!),
    references: paths.filter((path) => path.includes("/references/")),
    prompts: paths.filter((path) => path.startsWith("agents/")),
    extensions: ["extensions/index.ts"],
    hooks: ["session_start", "before_agent_start", "context", "tool_result", "session_shutdown"],
    disabledFeatures: ["project_git_diff", "evidence_observer", "pi_subagents"],
  };
  return {
    digest,
    release: "0.20.0",
    components,
    document: sorted.find((file) => file.path === "skills/do-it-core/SKILL.md")!.contents,
  };
}

// A directory selection may arrive in any order. Bind the exact UTF-8 text and
// each root-relative name, independently of JS object key order and locale.
export function managedSkillDigest(document: string, files?: ManagedSkillFiles) {
  const encoder = new TextEncoder();
  const valid = (text: string) =>
    !/\p{Surrogate}/u.test(text) && !text.includes("\0") && encoder.encode(text).length <= 32_768;
  if (!document || !valid(document)) throw new Error("Invalid SKILL.md");
  if (!files) return Hex.encode(sha256(encoder.encode(document)));
  const entries = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let size = encoder.encode(document).length;
  const seen = new Set<string>();
  for (const { path, contents } of entries) {
    const [root, ...parts] = path.split("/");
    const key = path.normalize("NFC").toLowerCase();
    if (
      (root !== "references" && root !== "scripts") ||
      parts.length === 0 ||
      parts.some(
        (part) =>
          !/^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*$/u.test(part) ||
          part.endsWith(".") ||
          part.endsWith(" "),
      ) ||
      seen.has(key) ||
      !valid(contents)
    )
      throw new Error("Invalid skill resource");
    seen.add(key);
    size += encoder.encode(contents).length;
    if (size > 131_072) throw new Error("Skill directory exceeds 128 KiB");
  }
  const source = JSON.stringify([document, entries.map(({ path, contents }) => [path, contents])]);
  return Hex.encode(sha256(encoder.encode(source)));
}

export interface ResolvedBotSkills {
  readonly entries: ReadonlyArray<AvailableSkillEntry>;
  readonly allowedSkillIds: ReadonlyArray<SkillId>;
}

const PROJECT_SCOPED_RAW_VALUES = new Set(["project", "workspace", "local"]);

export function classifyProviderSkillScope(rawScope: string | undefined): BotSkillScope {
  const normalized = rawScope?.trim().toLowerCase();
  return normalized !== undefined && PROJECT_SCOPED_RAW_VALUES.has(normalized)
    ? "project"
    : "pi_global";
}

function mapProviderSkill(
  skill: ServerProviderSkill,
  targetProjectId: ProjectId | null,
): DiscoveredBotSkill | null {
  const scope = classifyProviderSkillScope(skill.scope);
  // Check raw skill scope before checking projectless target so project skills never leak as global.
  if (scope === "project" && targetProjectId === null) {
    return null;
  }
  return {
    name: skill.name,
    scope,
    projectId: scope === "project" ? targetProjectId : null,
    path: skill.path,
    providerEnabled: skill.enabled,
    ...(skill.description === undefined ? {} : { description: skill.description }),
    ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
    ...(skill.shortDescription === undefined ? {} : { shortDescription: skill.shortDescription }),
    ...(skill.userInvocable === undefined ? {} : { userInvocable: skill.userInvocable }),
  };
}

export type SkillCatalogFreshness = "unloaded" | "load_failed" | "valid_empty" | "stale" | "fresh";

export function readBotSkillCatalog(
  provider: ServerProvider | undefined,
  targetProjectId: ProjectId | null,
  cwd: string | null | undefined,
  nowMs: number,
): { freshness: SkillCatalogFreshness; discovered: ReadonlyArray<DiscoveredBotSkill> } {
  if (provider === undefined) return { freshness: "unloaded", discovered: [] };
  if (
    provider.driver !== PI_DRIVER_KIND ||
    !provider.enabled ||
    !provider.installed ||
    provider.availability === "unavailable" ||
    provider.status === "error"
  ) {
    return { freshness: "load_failed", discovered: [] };
  }
  const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  const scoped = targetProjectId !== null || !!cwd;
  if (scoped && workspace === undefined) return { freshness: "unloaded", discovered: [] };
  if (
    !scoped &&
    provider.catalogDigest !== undefined &&
    provider.loadedCatalogDigest === undefined
  ) {
    return { freshness: "unloaded", discovered: [] };
  }
  const stale =
    workspace !== undefined
      ? !isProviderWorkspaceSnapshotCurrent(workspace, nowMs) ||
        workspace.slashCommandsPending === true
      : provider.catalogDigest !== provider.loadedCatalogDigest;
  const raw = scoped ? workspace!.skills : provider.skills;
  const discovered = raw.flatMap((skill) => {
    const mapped = mapProviderSkill(skill, workspace === undefined ? null : targetProjectId);
    return mapped === null ? [] : [mapped];
  });
  return { freshness: stale ? "stale" : discovered.length ? "fresh" : "valid_empty", discovered };
}

export function discoveredSkillsFromProviders(
  providers: ReadonlyArray<ServerProvider>,
  targetProjectId: ProjectId | null,
  cwd?: string | null,
  nowMs?: number,
): ReadonlyArray<DiscoveredBotSkill> {
  if (providers.length !== 1) return [];
  // @effect-diagnostics-next-line globalDate:off
  return readBotSkillCatalog(providers[0], targetProjectId, cwd, nowMs ?? Date.now()).discovered;
}

/**
 * Resolves Pi same-name collision precedence FIRST (project-local overrides user-local while
 * preserving Pi discovery order within each tier), THEN intersects winners with Bot user config.
 * Disabling a winning project skill leaves its shadowed global sibling disabled/unexposed.
 */
export function resolveBotSkills(input: {
  readonly discovered: ReadonlyArray<DiscoveredBotSkill>;
  readonly configs: ReadonlyArray<Pick<BotSkillConfig, "skillId" | "enabled">>;
  readonly targetProjectId: ProjectId | null;
  readonly managed?: ReadonlyArray<ManagedSkillPackage>;
}): ResolvedBotSkills {
  // Host-managed Markdown is separate from Pi discovery. Existing global entries win a
  // same-name collision; project overrides still take precedence over both.
  const candidates = input.managed?.length
    ? [
        ...input.discovered,
        ...input.managed.map((pkg): DiscoveredBotSkill => ({
          skillId: pkg.skillId,
          name: pkg.name,
          description: pkg.description,
          scope: "pi_global",
          projectId: null,
          path: pkg.skillId,
          providerEnabled: pkg.enabled && pkg.supported,
        })),
      ]
    : input.discovered;
  const inScope = candidates
    .filter((skill) =>
      skill.scope === "pi_global"
        ? skill.projectId === null
        : input.targetProjectId !== null && skill.projectId === input.targetProjectId,
    )
    .map((skill, index) => ({
      ...skill,
      index,
      skillId:
        skill.skillId ??
        deriveBotSkillId({
          scope: skill.scope,
          projectId: skill.projectId,
          path: skill.path,
        }),
    }));

  const winnersByName = new Map<string, (typeof inScope)[number]>();
  for (const candidate of inScope) {
    const current = winnersByName.get(candidate.name);
    if (current === undefined || (current.scope === "pi_global" && candidate.scope === "project")) {
      winnersByName.set(candidate.name, candidate);
    }
  }

  const enabledById = new Map(input.configs.map((config) => [config.skillId, config.enabled]));
  const entries: Array<AvailableSkillEntry> = [];
  const allowedSkillIds: Array<SkillId> = [];

  for (const item of inScope) {
    const winner = winnersByName.get(item.name)!;
    const isWinner = winner.index === item.index;
    const enabled = enabledById.get(item.skillId) ?? !isManagedSkill(item.skillId);
    const providerEnabled = item.providerEnabled ?? true;
    const effective = isWinner && providerEnabled && enabled;
    entries.push({
      skillId: item.skillId,
      name: item.name,
      scope: item.scope,
      projectId: item.projectId,
      path: item.path,
      ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.displayName === undefined ? {} : { displayName: item.displayName }),
      ...(item.shortDescription === undefined ? {} : { shortDescription: item.shortDescription }),
      ...(item.userInvocable === undefined ? {} : { userInvocable: item.userInvocable }),
      providerEnabled,
      enabled,
      effective,
      shadowedBy: isWinner
        ? null
        : {
            skillId: winner.skillId,
            name: winner.name,
            scope: winner.scope,
            projectId: winner.projectId,
            path: winner.path,
          },
    });
    if (effective) allowedSkillIds.push(item.skillId);
  }

  return { entries, allowedSkillIds };
}
