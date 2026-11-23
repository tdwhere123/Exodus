import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { SkillId } from "../../../../../packages/contracts/src/exodus/execution.ts";
import { resolveExecutionSkills } from "./skillResolution.ts";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const makeSkill = Effect.fn("ExecutionSkillsTest.makeSkill")(function* (
  id: string,
  projectId: ProjectId | null,
  name = id,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();
  const file = path.join(directory, "SKILL.md");
  yield* fs.writeFileString(file, "# Fixture");
  return { id: SkillId.make(id), name, projectId, path: yield* fs.realPath(file), enabled: true };
});

it.effect("keeps skills within the frozen project and does not change tools on resume", () =>
  Effect.gen(function* () {
    const global = yield* makeSkill("global", null);
    const a = yield* makeSkill("a", projectA);
    const b = yield* makeSkill("b", projectB);
    const denied = yield* makeSkill("denied", projectA);
    const catalog = [global, a, b, denied];
    const snapshot = {
      projectId: projectA,
      allowedSkillIds: [global.id, a.id, b.id],
      allowedToolIds: [],
      modelSelection: { model: "local/original" },
    };
    const expected = [global, a].map(({ id, name, path }) => ({ id, name, path }));
    expect(yield* resolveExecutionSkills(snapshot, catalog)).toEqual(expected);
    const resumed = { ...snapshot, modelSelection: { model: "local/switched" } };
    expect(yield* resolveExecutionSkills(resumed, catalog)).toEqual(expected);
    expect(resumed.allowedToolIds).toEqual([]);
    const switched = yield* resolveExecutionSkills({ ...snapshot, projectId: projectB }, catalog);
    expect(switched.map((skill) => skill.id)).toEqual([global.id, b.id]);
    const scratch = yield* resolveExecutionSkills({ ...snapshot, projectId: null }, catalog);
    expect(scratch.map((skill) => skill.id)).toEqual([global.id]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("preserves native name precedence and excludes directory discovery inputs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const winner = yield* makeSkill("winner", projectA, "shared");
    const other = yield* makeSkill("shadowed", null, "shared");
    const directory = {
      id: SkillId.make("directory"),
      name: "directory",
      path: path.join(yield* fs.makeTempDirectoryScoped(), "directory.md"),
      projectId: projectA,
      enabled: true,
    };
    yield* fs.makeDirectory(directory.path);
    const selection = { projectId: projectA, allowedSkillIds: [other.id, directory.id] };
    expect(yield* resolveExecutionSkills(selection, [winner, other, directory])).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
