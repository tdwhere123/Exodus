// @effect-diagnostics nodeBuiltinImport:off - exercise the real byte reader.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { TEST_FORMATS } from "../../testkit/harness/usageTestFormats.ts";
import { readTranscriptRecords } from "../../../src/execution/usage/usageTranscriptReader.ts";

let dir: string;
beforeEach(async () => {
  dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-stream-"));
});
afterEach(async () => {
  await NodeFSP.rm(dir, { recursive: true, force: true });
});

const timestamp = "2026-08-01T10:00:00Z";
const bulky = "😀".repeat(40_000);

describe("usage transcript streaming", () => {
  it("parses a large Pi transcript with multibyte UTF-8 across chunk boundaries", async () => {
    const path = NodePath.join(dir, "session.jsonl");
    const lines = [
      JSON.stringify({ type: "session", id: "s1" }),
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp,
        message: {
          role: "assistant",
          provider: "openai",
          model: "gpt-6.1-sol",
          usage: { input: 100, output: 99 },
          note: bulky,
        },
      }),
    ];
    await NodeFSP.writeFile(path, `${lines.join("\n")}\n`);
    const result = await readTranscriptRecords(path, TEST_FORMATS.pi, undefined, {
      streamingThresholdBytes: 256 * 1024,
    });
    expect(result?.records[0]?.totals.outputTokens).toBe(99);
  });
});
