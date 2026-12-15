import { expect, it } from "@effect/vitest";
import {
  DOCUMENT_PROGRAM_LIMITS as limits,
  DocumentProgramError,
  parseDocumentProgram,
  parseUniqueJson,
  runDocumentProgram,
} from "@exodus/observation-core/documentProgram";

const program = (...steps: unknown[]) => JSON.stringify({ apiVersion: 1, steps });
const uppercase = { op: "uppercase" };
const replace = (find: string, value: string) => ({ op: "replace", find, with: value });

it("distinguishes JSON delimiters in quoted text from duplicate nested members", () => {
  const value = { examples: [{ text: 'a:"b":\\' }] };
  expect(parseUniqueJson(JSON.stringify(value))).toEqual(value);
  expect(() => parseUniqueJson('{"steps":[{"op":"uppercase","\\u006fp":"lowercase"}]}')).toThrow(
    SyntaxError,
  );
});

it("runs fixed text operations and accounts for intermediate UTF-8 bytes", () => {
  const json = program(
    { op: "stripMarkdownHeadings" },
    { op: "keepLines", contains: "a." },
    replace("a.", "文"),
    uppercase,
    { op: "lowercase" },
  );
  expect(runDocumentProgram(json, "# a.F\nax")).toEqual({
    text: "文f",
    usage: { steps: 5, inputBytes: 8, outputBytes: 4, workUnits: 8 + 2 * (6 + 3 + 4 + 4) + 4 },
  });
  expect(runDocumentProgram(json, "other").text).toBe("");
  expect(runDocumentProgram(program(replace(".", "$&:$1")), "a.").text).toBe("a$&:$1");
  expect(runDocumentProgram(program(replace("文", "")), "中文").text).toBe("中");
});

it("rejects unsupported versions, duplicate keys, extra fields and malformed operations", () => {
  for (const json of [
    "{",
    "null",
    '{"apiVersion":2,"steps":[{"op":"uppercase"}]}',
    '{"apiVersion":1,"steps":[{"op":"lowercase","op":"uppercase"}]}',
    '{"apiVersion":1,"steps":[{"op":"uppercase"}],"path":"x"}',
    program(),
    program(null),
    program({ op: "repeat" }),
    program({ ...uppercase, callback: "run" }),
    program({ op: "keepLines", contains: {} }),
    program(replace("", "x")),
    program(replace("a", "\ud800")),
  ]) {
    expect(() => parseDocumentProgram(json)).toThrow(
      new DocumentProgramError({ reason: "invalid_program" }),
    );
  }
});

it("bounds program bytes, steps, literals, input, intermediate expansion and total work", () => {
  for (const json of [
    " ".repeat(limits.programBytes) + program(uppercase),
    program(...Array.from({ length: limits.steps + 1 }, () => ({ ...uppercase }))),
    program(replace("文".repeat(limits.matchBytes), "")),
    program(replace("a", "x".repeat(limits.replacementBytes + 1))),
  ]) {
    expect(() => parseDocumentProgram(json)).toThrow(
      new DocumentProgramError({ reason: "program_limit" }),
    );
  }
  const full = "a".repeat(limits.inputBytes);
  expect(() => runDocumentProgram(program(uppercase), "文".repeat(limits.inputBytes))).toThrow(
    new DocumentProgramError({ reason: "input_limit" }),
  );
  const expand = program(replace("a", "x".repeat(limits.replacementBytes)), replace("x", ""));
  expect(() => runDocumentProgram(expand, full)).toThrow(
    new DocumentProgramError({ reason: "output_limit" }),
  );
  const atLimit = limits.workUnits / (2 * limits.inputBytes);
  expect(
    runDocumentProgram(program(...Array.from({ length: atLimit }, () => ({ ...uppercase }))), full)
      .usage.workUnits,
  ).toBe(limits.workUnits);
  expect(() =>
    runDocumentProgram(
      program(...Array.from({ length: atLimit + 1 }, () => ({ ...uppercase }))),
      full,
    ),
  ).toThrow(new DocumentProgramError({ reason: "work_limit" }));
});

it("does not publish a cancelled result or retain state across independent calls", () => {
  const json = program(uppercase);
  const revoked = new AbortController();
  revoked.abort();
  expect(() => runDocumentProgram(json, "first", revoked.signal)).toThrow(
    new DocumentProgramError({ reason: "aborted" }),
  );
  expect(runDocumentProgram(json, "second").text).toBe("SECOND");
  expect(runDocumentProgram(json, "").usage.workUnits).toBe(0);
});
