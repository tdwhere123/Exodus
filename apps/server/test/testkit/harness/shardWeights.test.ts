// @effect-diagnostics nodeBuiltinImport:off - Uses disposable logical paths for validating reports.
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { deriveShardWeights } from "../../../scripts/update-test-shard-weights.ts";

const discoveryRoot = NodePath.resolve("discovered-server");
const reportRoot = NodePath.resolve("reported-server");
const discovered = [
  { file: NodePath.join(discoveryRoot, "test/a.test.ts") },
  { file: NodePath.join(discoveryRoot, "test/b.test.ts") },
];
const first = {
  name: NodePath.join(reportRoot, "test/a.test.ts"),
  status: "passed",
  startTime: 100,
  endTime: 1300,
  assertionResults: [{ status: "passed" }],
};
const skipped = {
  name: NodePath.join(reportRoot, "test/b.test.ts"),
  status: "passed",
  startTime: 100,
  endTime: 100,
  assertionResults: [{ status: "skipped" }],
};
const report = {
  success: true,
  numFailedTests: 0,
  numFailedTestSuites: 0,
  numTotalTests: 2,
  numPassedTests: 1,
  testResults: [first, skipped],
};
const derive = (overrides: Partial<Parameters<typeof deriveShardWeights>[0]> = {}) =>
  deriveShardWeights({
    report,
    discovered,
    discoveryRoot,
    reportRoot,
    previous: { "test/b.test.ts": 3.5, "test/obsolete.test.ts": 4 },
    ...overrides,
  });
it("uses complete measured durations and preserves an intentionally skipped file's previous measurement", () => {
  expect(derive()).toEqual({ "test/a.test.ts": 1.2, "test/b.test.ts": 3.5 });
  expect(derive({ previous: {} })).toEqual({ "test/a.test.ts": 1.2 });
});
it.each([
  { ...report, success: false },
  { ...report, numFailedTests: 1 },
  { ...report, numFailedTestSuites: 1 },
  { ...report, numTotalTests: 3 },
  { ...report, testResults: [first] },
  { ...report, testResults: [first, first] },
  {
    ...report,
    testResults: [
      { ...first, name: NodePath.resolve(reportRoot, "..", "outside.test.ts") },
      skipped,
    ],
  },
  { ...report, testResults: [{ ...first, endTime: Infinity }, skipped] },
  { ...report, testResults: [{ ...first, endTime: 99 }, skipped] },
  { ...report, testResults: [{ ...first, status: "failed" }, skipped] },
  { ...report, testResults: [{ ...first, assertionResults: [{ status: "pending" }] }, skipped] },
])("refuses failed, partial, duplicate, unfinished or malformed reports", (bad) => {
  expect(() => derive({ report: bad })).toThrow();
});
it("refuses incomplete or duplicate discovery and never treats all-skipped as measured", () => {
  expect(() => derive({ discovered: [] })).toThrow();
  expect(() => derive({ discovered: [discovered[0], discovered[0]] })).toThrow();
  expect(() =>
    derive({
      report: {
        ...report,
        numPassedTests: 0,
        testResults: [{ ...first, assertionResults: [{ status: "skipped" }] }, skipped],
      },
    }),
  ).toThrow();
});
