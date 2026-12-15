import { expect, it } from "@effect/vitest";
import { prepareSkillDirectory } from "../../../src/bot/index.ts";
import { makeManageSkillPackageEnvelope } from "../../../src/bot/identity/envelopes.ts";

const main = {
  path: "SKILL.md",
  contents: "---\nname: airport\ndescription: Airport\n---\nLookup.",
};
const resource = { path: "references/airports.md", contents: "Airport index" };
const script = { path: "scripts/list.py", contents: "print('not executed')" };

it("binds selected resource paths and contents independent of selection order", () => {
  const source = prepareSkillDirectory([main, resource, script]);
  expect(source.directory?.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(prepareSkillDirectory([script, main, resource]).directory?.digest).toEqual(
    source.directory?.digest,
  );
  for (const changed of [
    { ...script, path: "scripts/new.py" },
    { ...script, contents: "Changed" },
  ])
    expect(prepareSkillDirectory([changed, main, resource]).directory?.digest).not.toEqual(
      source.directory?.digest,
    );
  const envelope = makeManageSkillPackageEnvelope({
    requestId: "install",
    expectedVersion: null,
    payload: { operation: "install", ...source },
  });
  expect(envelope.payload).toEqual({ operation: "install", ...source });
  expect(prepareSkillDirectory([main])).toEqual({ document: main.contents });
});

it("does not include paths outside the selected resources, aliases or oversized UTF-8", () => {
  for (const invalid of [
    [resource],
    [main, main],
    [main, resource, { ...resource, path: "references/AIRPORTS.md" }],
    [main, { ...resource, path: "references/../other" }],
    [main, { ...script, path: "/scripts/x" }],
    [main, { ...script, path: "scripts\\x" }],
    [main, { ...script, path: "other/x" }],
    [main, { ...resource, contents: "旅".repeat(11000) }],
    [
      main,
      ...Array.from({ length: 5 }, (_, i) => ({
        path: "scripts/" + i,
        contents: "x".repeat(30_000),
      })),
    ],
  ])
    expect(() => prepareSkillDirectory(invalid)).toThrow();
});
