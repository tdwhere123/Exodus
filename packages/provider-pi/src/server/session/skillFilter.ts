type PiSkill = {
  readonly name: string;
  readonly path: string;
};

type PiCommand = {
  readonly name: string;
  readonly source: string;
  readonly sourceInfo?: { readonly path?: string };
};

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
