import { requiresConversationBridge } from "@exodus/provider-core/server/toolCeiling";

export type PiSkill = {
  readonly id?: string;
  readonly name: string;
  readonly path: string;
  readonly piPackage?: {
    readonly extension: string;
    readonly prompts: readonly string[];
  };
};

type PiCommand = {
  readonly name: string;
  readonly source: string;
  readonly sourceInfo?: { readonly path?: string };
};

// The Host resolves each file before launch. The guard checks the actual file again at use.
export function isDesktopSkillPath(path: string, platform: NodeJS.Platform) {
  const windows = platform === "win32";
  const absolute = windows ? /^[a-z]:[\\/]/i.test(path) : path.startsWith("/");
  if (!absolute || path.includes("\0")) return false;
  const parts = path.split(windows ? /[\\/]/ : "/");
  return (
    !parts.some((part) => part === "." || part === "..") && /^.+\.md$/i.test(parts.at(-1) ?? "")
  );
}

export function selectProtectedPiSkills(
  skills: ReadonlyArray<PiSkill>,
  platform: NodeJS.Platform,
): ReadonlyArray<PiSkill> {
  if (!requiresConversationBridge(platform)) return skills;
  // Only the primary skill carries the extension, but its entire package shares a grant.
  const packages = new Set(skills.filter((skill) => skill.piPackage).map((skill) => skill.id));
  if (packages.has(undefined)) return [];
  return skills
    .filter(({ id, path }) => !packages.has(id) && isDesktopSkillPath(path, platform))
    .map(({ name, path }) => ({ name, path }));
}

export function buildPiSkillArgs(skills: ReadonlyArray<PiSkill>): ReadonlyArray<string> {
  // Use only the resolved, individual files. Pi treats --skill directories as discovery roots.
  return [
    "--no-skills",
    ...[...new Set(skills.map(({ path }) => path))].flatMap((path) => ["--skill", path]),
  ];
}

export function allowsPiSkillCommand(skills: ReadonlyArray<PiSkill>, command: PiCommand): boolean {
  return (
    command.source === "skill" &&
    skills.some(
      ({ name, path }) => command.name === `skill:${name}` && command.sourceInfo?.path === path,
    )
  );
}
