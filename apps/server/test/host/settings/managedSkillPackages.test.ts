import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { parseSkillDocument } from "../../../src/host/settings/managedSkillPackages.ts";

const document = "---\nname: note-taking\ndescription: 会议记录\n---\nSummarize notes.";

it.effect("keeps the body opaque and gives versionless Markdown a content-bound release", () =>
  Effect.gen(function* () {
    const parsed = yield* parseSkillDocument("\uFEFF" + document.replaceAll("\n", "\r\n"));
    assert.equal(parsed.name, "note-taking");
    assert.equal(parsed.description, "会议记录");
    assert.equal(parsed.release, parsed.digest.slice(0, 12));
    expect(parsed.markdown).toContain("\n---\nSummarize notes.");
  }),
);

it.effect(
  "rejects ambiguous headers, extra resources, missing content and oversized UTF-8 input",
  () =>
    Effect.gen(function* () {
      for (const invalid of [
        "SKILL.md",
        document.replace("note-taking", "Not a slug"),
        document.replace("name:", "name: duplicate\nname:"),
        document.replace("description:", "files: [resource.md]\ndescription:"),
        document.replace("description:", "version: ''\ndescription:"),
        document.replace("会议记录", "   "),
        document.replace("Summarize notes.", " "),
        document.replace("name:", "#" + ".".repeat(4096) + "\nname:"),
        document + "中".repeat(11000),
        document + "\0",
      ]) {
        assert.deepEqual(yield* Effect.flip(parseSkillDocument(invalid)), {
          _tag: "configuration_unavailable",
        });
      }
    }),
);

it.effect("accepts license metadata without injecting it into the runtime header", () =>
  Effect.gen(function* () {
    const licensed = document.replace("description:", "license: See LICENSE.txt\ndescription:");
    const parsed = yield* parseSkillDocument(licensed);
    expect(parsed.markdown).not.toContain("license:");
    assert.notEqual(parsed.digest, (yield* parseSkillDocument(document)).digest);
  }),
);
