import { assert, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";

import {
  encodeNativeFiles,
  managedPiPackagesSupported,
  managedSkillsSupported,
  parseSkillDocument,
  readNativePackage,
} from "../../../src/host/settings/managedSkillPackages.ts";

const document = "---\nname: note-taking\ndescription: 会议记录\n---\nSummarize notes.";
const provideHost = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  platform: NodeJS.Platform,
  architecture: string,
) =>
  effect.pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Architecture, architecture),
  );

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

it.effect("separates text skill host support from Linux x64 native Pi package support", () =>
  Effect.gen(function* () {
    for (const [platform, architecture, textExpected, nativeExpected] of [
      ["linux", "x64", true, true],
      ["win32", "x64", true, false],
      ["darwin", "x64", true, false],
      ["darwin", "arm64", true, false],
      ["linux", "arm64", false, false],
      ["win32", "arm64", false, false],
      ["freebsd", "x64", false, false],
    ] as const) {
      assert.equal(
        yield* provideHost(managedSkillsSupported, platform, architecture),
        textExpected,
      );
      assert.equal(
        yield* provideHost(managedPiPackagesSupported, platform, architecture),
        nativeExpected,
      );
    }
  }),
);

it.effect("rejects unreviewed native package files, arbitrary scripts and digest mismatches", () =>
  Effect.gen(function* () {
    const files = [
      { path: "skills/arbitrary/SKILL.md", contents: document },
      { path: "extensions/index.ts", contents: "export default function () {}" },
    ];
    const encoded = yield* encodeNativeFiles(files);
    for (const [json, digest] of [
      ["not-json", "a".repeat(64)],
      ["[]", "a".repeat(64)],
      [encoded, "a".repeat(64)],
    ] as const) {
      assert.deepEqual(yield* Effect.flip(readNativePackage(json, digest)), {
        _tag: "configuration_unavailable",
      });
    }
  }),
);
