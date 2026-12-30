import { expect, it } from "vite-plus/test";

import {
  allowsPiSkillCommand,
  buildPiSkillArgs,
  selectProtectedPiSkills,
} from "../../../src/server/session/skillFilter.ts";

const instructions = { name: "instructions", path: "/project/skills/instructions/SKILL.md" };
const settings = { name: "settings", path: "/global/skills/settings/SKILL.md" };

it("disables discovery and supplies only explicit, deduplicated skill files", () => {
  expect(buildPiSkillArgs([])).toEqual(["--no-skills"]);
  expect(buildPiSkillArgs([instructions, settings, instructions])).toEqual([
    "--no-skills",
    "--skill",
    instructions.path,
    "--skill",
    settings.path,
  ]);
});

it("matches the runtime skill source, name and file together", () => {
  const command = {
    source: "skill",
    name: "skill:instructions",
    sourceInfo: { path: instructions.path },
  };
  expect(allowsPiSkillCommand([instructions], command)).toBe(true);
  expect(allowsPiSkillCommand([], command)).toBe(false);
  expect(allowsPiSkillCommand([instructions], { ...command, source: "extension" })).toBe(false);
  expect(allowsPiSkillCommand([instructions], { ...command, name: "skill:settings" })).toBe(false);
  expect(
    allowsPiSkillCommand([instructions], { ...command, sourceInfo: { path: "/other/SKILL.md" } }),
  ).toBe(false);
  expect(allowsPiSkillCommand([instructions], { name: command.name, source: "skill" })).toBe(false);
});

it("does not partially load an unidentified native package on desktop", () => {
  const pkg = { ...instructions, piPackage: { extension: "/plugin/entry.ts", prompts: [] } };
  expect(selectProtectedPiSkills([pkg, settings], "darwin")).toEqual([]);
  expect(selectProtectedPiSkills([pkg, settings], "linux")).toEqual([pkg, settings]);
});
