import { expect, it } from "@effect/vitest";
import {
  buildDocumentPackage,
  parseDocumentPackage,
  trialDocumentPackage,
  type DocumentPackage,
} from "@exodus/observation-core/documentPackage";

const sample = {
  manifest: {
    apiVersion: 1,
    id: "local.headings",
    version: "1.2.0",
    provides: { name: "document.extract", major: 1 },
    input: "document",
  },
  title: "Extract headings",
  permissions: ["selection"],
  program: { apiVersion: 1, steps: [{ op: "stripMarkdownHeadings" }] },
  tests: [
    { input: "# Hello", expected: "Hello" },
    { input: "## 标题", expected: "标题" },
  ],
} as const satisfies DocumentPackage;

it("builds a data-only package and reports measured usage without returning the material", () => {
  const json = buildDocumentPackage(sample);
  expect(parseDocumentPackage(json)).toEqual(sample);
  expect(trialDocumentPackage(json)).toEqual({
    passed: true,
    tests: [
      { passed: true, usage: { steps: 1, inputBytes: 7, outputBytes: 5, workUnits: 12 } },
      { passed: true, usage: { steps: 1, inputBytes: 9, outputBytes: 6, workUnits: 15 } },
    ],
  });
  const mismatch = buildDocumentPackage({
    ...sample,
    tests: [sample.tests[0], { ...sample.tests[1], expected: "different" }],
  });
  expect(trialDocumentPackage(mismatch)).toMatchObject({
    passed: false,
    tests: [{ passed: true }, { passed: false }],
  });
});

it("rejects a reserved identity, a different service contract or an undeclared capability", () => {
  const json = JSON.stringify(sample);
  expect(() =>
    parseDocumentPackage(json.replace('"id":', '"id":"exodus.document.extract","id":')),
  ).toThrow();
  expect(() => parseDocumentPackage(json.replace('"op":', '"op":"eval","op":'))).toThrow();
  for (const patch of [
    { id: "exodus.document.extract" },
    { id: "Local.headings" },
    { id: "local.headings\n" },
    { version: "1.2.0\n" },
    { version: "latest" },
    { apiVersion: 2 },
    { provides: { name: "not a service", major: 1 } },
    { provides: { name: "document.extract", major: 0 } },
    { provides: { ...sample.manifest.provides, script: "ignored" } },
    { input: sample.manifest.provides },
  ]) {
    const manifest = { ...sample.manifest, ...patch };
    expect(() => parseDocumentPackage(JSON.stringify({ ...sample, manifest }))).toThrow();
  }
  for (const patch of [
    { permissions: [] },
    {
      manifest: { ...sample.manifest, input: { name: "other.data", major: 2 } },
      permissions: ["selection", "observationSummary"],
    },
    { permissions: ["selection", "filename"] },
    { entrypoint: "./run.js" },
    { title: " " },
    { program: { apiVersion: 1, steps: [{ op: "eval" }] } },
    { tests: [] },
    { tests: [{ input: "", expected: "value" }] },
    { tests: [{ input: "data", expected: "" }] },
    { tests: [{ ...sample.tests[0], path: "file.txt" }] },
  ]) {
    expect(() => parseDocumentPackage(JSON.stringify({ ...sample, ...patch }))).toThrow();
  }
});

it("limits package bytes and trial count and propagates cancellation and program limits", () => {
  expect(() => parseDocumentPackage("界".repeat(22000))).toThrow(RangeError);
  expect(() =>
    buildDocumentPackage({ ...sample, tests: Array(9).fill(sample.tests[0]) }),
  ).toThrow();
  expect(() => trialDocumentPackage(buildDocumentPackage(sample), AbortSignal.abort())).toThrow(
    "aborted",
  );
  const large = buildDocumentPackage({
    ...sample,
    program: { apiVersion: 1, steps: [{ op: "replace", find: "a", with: "b".repeat(1024) }] },
    tests: [{ input: "a".repeat(65), expected: "overflow" }],
  });
  expect(() => trialDocumentPackage(large)).toThrow("output_limit");
});
