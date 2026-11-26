import { describe, expect, it } from "vite-plus/test";
import { ProjectId, ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@exodus/contracts";

import {
  classifyProviderSkillScope,
  discoveredSkillsFromProviders,
  resolveBotSkills,
} from "./botSkills.ts";

const provider = (skills: ServerProvider["skills"]): ServerProvider => ({
  instanceId: ProviderInstanceId.make("pi-1"),
  driver: ProviderDriverKind.make("pi"),
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  availability: "available",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: "2026-11-26T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [...skills],
});

describe("shared Bot skill resolution", () => {
  it("excludes project/workspace/local skills when targetProjectId is null instead of classifying as pi_global", () => {
    expect(classifyProviderSkillScope("project")).toBe("project");
    expect(classifyProviderSkillScope("workspace")).toBe("project");
    expect(classifyProviderSkillScope("local")).toBe("project");
    expect(classifyProviderSkillScope("user")).toBe("pi_global");

    const discovered = discoveredSkillsFromProviders(
      [
        provider([
          { name: "deploy", path: "/repo/.agents/skills/deploy/SKILL.md", scope: "project", enabled: true },
          { name: "local-only", path: "/repo/.pi/local/SKILL.md", scope: "local", enabled: true },
          { name: "ws-only", path: "/repo/.pi/ws/SKILL.md", scope: "workspace", enabled: true },
          { name: "notes", path: "/home/.pi/skills/notes/SKILL.md", scope: "user", enabled: true },
        ]),
      ],
      null,
    );

    expect(discovered).toHaveLength(1);
    expect(discovered[0]).toMatchObject({ name: "notes", scope: "pi_global", projectId: null });

    const resolved = resolveBotSkills({
      discovered,
      configs: [],
      targetProjectId: null,
    });
    expect(resolved.entries.map((entry) => entry.name)).toEqual(["notes"]);

    const projectId = ProjectId.make("project-1");
    const projectDiscovered = discoveredSkillsFromProviders(
      [
        provider([
          { name: "deploy", path: "/repo/.agents/skills/deploy/SKILL.md", scope: "project", enabled: true },
        ]),
      ],
      projectId,
    );
    expect(projectDiscovered).toEqual([
      expect.objectContaining({ name: "deploy", scope: "project", projectId }),
    ]);
  });
});
