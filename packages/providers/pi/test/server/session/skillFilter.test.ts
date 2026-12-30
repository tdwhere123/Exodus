import { expect, it } from "vite-plus/test";

import {
  allowsPiSkillCommand,
  buildPiSkillArgs,
  isDesktopSkillPath,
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
  expect(selectProtectedPiSkills([{ ...pkg, id: "" }, settings], "darwin")).toEqual([]);
  expect(selectProtectedPiSkills([pkg, settings], "linux")).toEqual([pkg, settings]);
});

it("drops every skill in a native package on desktop and non-Linux hosts while retaining valid desktop text skills", () => {
  const primary = {
    id: "managed:pkg",
    name: "do-it-core",
    path: "/tmp/exodus-skills/pi-1/skills/do-it-core/SKILL.md",
    piPackage: {
      extension: "/tmp/exodus-skills/pi-1/entry.ts",
      prompts: ["/tmp/exodus-skills/pi-1/agents/planner.md"],
    },
  };
  const child = {
    id: "managed:pkg",
    name: "do-it-review",
    path: "/tmp/exodus-skills/pi-1/skills/do-it-review/SKILL.md",
  };
  const text = {
    id: "managed:text",
    name: "notes",
    path: "/tmp/exodus-skills/text-1/SKILL.md",
  };

  expect(selectProtectedPiSkills([primary, child, text], "darwin")).toEqual([
    { name: text.name, path: text.path },
  ]);
  expect(selectProtectedPiSkills([primary, child, text], "freebsd")).toEqual([
    { name: text.name, path: text.path },
  ]);
  expect(selectProtectedPiSkills([primary, child, text], "linux")).toEqual([primary, child, text]);

  const winPrimary = {
    ...primary,
    path: "C:\\Temp\\exodus-skills\\pi-1\\skills\\do-it-core\\SKILL.md",
    piPackage: {
      extension: "C:\\Temp\\exodus-skills\\pi-1\\entry.ts",
      prompts: ["C:\\Temp\\exodus-skills\\pi-1\\agents\\planner.md"],
    },
  };
  const winChild = {
    ...child,
    path: "C:\\Temp\\exodus-skills\\pi-1\\skills\\do-it-review\\SKILL.md",
  };
  const winText = {
    ...text,
    path: "C:\\Temp\\exodus-skills\\text-1\\SKILL.md",
  };
  const winUnc = {
    id: "managed:unc",
    name: "unc",
    path: "\\\\server\\share\\SKILL.md",
  };
  expect(selectProtectedPiSkills([winPrimary, winChild, winText, winUnc], "win32")).toEqual([
    { name: winText.name, path: winText.path },
  ]);
});

it("validates desktop skill paths across POSIX and Windows rules", () => {
  expect(isDesktopSkillPath("/skills/guide/SKILL.md", "darwin")).toBe(true);
  expect(isDesktopSkillPath("skills/guide/SKILL.md", "darwin")).toBe(false);
  expect(isDesktopSkillPath("/skills/../guide/SKILL.md", "darwin")).toBe(false);
  expect(isDesktopSkillPath("/skills/./guide/SKILL.md", "darwin")).toBe(false);
  expect(isDesktopSkillPath("/skills/guide/run.sh", "darwin")).toBe(false);
  expect(isDesktopSkillPath("/skills/guide/SKILL.md\0", "darwin")).toBe(false);

  expect(isDesktopSkillPath("C:\\skills\\guide\\SKILL.md", "win32")).toBe(true);
  expect(isDesktopSkillPath("C:/skills/guide/SKILL.md", "win32")).toBe(true);
  expect(isDesktopSkillPath("\\\\server\\share\\SKILL.md", "win32")).toBe(false);
  expect(isDesktopSkillPath("C:SKILL.md", "win32")).toBe(false);
  expect(isDesktopSkillPath("C:\\skills\\..\\SKILL.md", "win32")).toBe(false);
});
