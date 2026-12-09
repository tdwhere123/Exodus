// @effect-diagnostics nodeBuiltinImport:off - resume coverage writes, appends
// to, and truncates real transcript files byte-exactly, mirroring the reader's
// own deliberate node:fs usage.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";

import { TEST_FORMATS } from "../../testkit/harness/usageTestFormats.ts";
import {
  listTranscriptFiles,
  readTranscriptRecords,
} from "../../../src/execution/usage/usageTranscriptReader.ts";

let dir: string;

beforeEach(async () => {
  dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-reader-test-"));
});

afterEach(async () => {
  await NodeFSP.rm(dir, { recursive: true, force: true });
});

function piSession(id: string): string {
  return `${JSON.stringify({ type: "session", id })}\n`;
}

function piMessage(id: string, output: number): string {
  return `${JSON.stringify({
    type: "message",
    id,
    timestamp: "2026-08-01T10:00:00Z",
    message: {
      role: "assistant",
      provider: "openai",
      model: "gpt-6.1-sol",
      usage: { input: 10, output },
    },
  })}\n`;
}

describe("usageTranscriptReader", () => {
  it("reads Pi transcript records", async () => {
    const path = NodePath.join(dir, "session.jsonl");
    await NodeFSP.writeFile(path, `${piSession("session-1")}${piMessage("msg_1", 5)}`);
    const result = await readTranscriptRecords(path, TEST_FORMATS.pi);
    assert.isNotNull(result);
    assert.equal(result!.records.length, 1);
    assert.equal(result!.records[0]?.provider, "pi");
    assert.equal(result!.records[0]?.sessionId, "session-1");
    assert.equal(result!.records[0]?.totals.outputTokens, 5);
  });

  it("resumes from a stored position", async () => {
    const path = NodePath.join(dir, "session.jsonl");
    await NodeFSP.writeFile(path, `${piSession("session-1")}${piMessage("msg_1", 5)}`);
    const first = await readTranscriptRecords(path, TEST_FORMATS.pi);
    assert.isNotNull(first);
    await NodeFSP.appendFile(path, piMessage("msg_2", 7));
    const second = await readTranscriptRecords(path, TEST_FORMATS.pi, first!.position);
    assert.equal(second!.records.length, 1);
    assert.equal(second!.records[0]?.totals.outputTokens, 7);
  });

  it("lists transcript files in a directory", async () => {
    await NodeFSP.writeFile(NodePath.join(dir, "a.jsonl"), piSession("a"));
    await NodeFSP.writeFile(NodePath.join(dir, "b.jsonl"), piSession("b"));
    const listed = await listTranscriptFiles(dir, 0);
    assert.deepEqual(listed.files.map((file) => NodePath.basename(file.path)).sort(), [
      "a.jsonl",
      "b.jsonl",
    ]);
  });
});
