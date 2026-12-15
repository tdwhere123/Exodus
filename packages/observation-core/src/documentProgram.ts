import * as Schema from "effect/Schema";

/** V1 programs contain data only. Limits are fixed by the interpreter, never by a package. */
export const DOCUMENT_PROGRAM_LIMITS = Object.freeze({
  programBytes: 8_192,
  steps: 16,
  inputBytes: 65_536,
  outputBytes: 65_536,
  workUnits: 524_288,
  matchBytes: 128,
  replacementBytes: 1_024,
});

type Step =
  | { readonly op: "stripMarkdownHeadings" | "uppercase" | "lowercase" | "countLines" }
  | { readonly op: "jsonField"; readonly field: string }
  | { readonly op: "replace"; readonly find: string; readonly with: string }
  | { readonly op: "keepLines"; readonly contains: string };

export interface DocumentProgram {
  readonly apiVersion: 1;
  readonly steps: readonly Step[];
}

const failure = Schema.Literals([
  "invalid_program",
  "invalid_input",
  "program_limit",
  "input_limit",
  "output_limit",
  "work_limit",
  "aborted",
]);
export class DocumentProgramError extends Schema.TaggedError<
  DocumentProgramError,
  { readonly brand: unique symbol }
>()("DocumentProgramError", { reason: failure }) {
  override get message() {
    return this.reason;
  }
}

const limits = DOCUMENT_PROGRAM_LIMITS;
const utf8 = new TextEncoder();
const bytes = (text: string) => utf8.encode(text).byteLength;

function fail(reason: typeof failure.Type): never {
  throw new DocumentProgramError({ reason });
}

function literal(value: unknown, replacement = false): string {
  if (typeof value !== "string" || !value.isWellFormed() || (!replacement && value.length === 0))
    fail("invalid_program");
  if (bytes(value) > (replacement ? limits.replacementBytes : limits.matchBytes))
    fail("program_limit");
  return value;
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail("invalid_program");
  return value as Record<string, unknown>;
}

function parseStep(step: Record<string, unknown>): Step {
  switch (step.op) {
    case "stripMarkdownHeadings":
    case "uppercase":
    case "lowercase":
    case "countLines":
      return { op: step.op };
    case "jsonField":
      return { op: step.op, field: literal(step.field) };
    case "replace":
      return { op: step.op, find: literal(step.find), with: literal(step.with, true) };
    case "keepLines":
      return { op: step.op, contains: literal(step.contains) };
    default:
      return fail("invalid_program");
  }
}

/** Callers enforce their wire byte limit first. Reject ambiguous keys before package validation. */
export function parseUniqueJson(json: string): unknown {
  if (typeof json !== "string") throw new SyntaxError("Expected JSON text");
  const parsed: unknown = JSON.parse(json);
  // JSON.parse keeps only the final value for a repeated name, including escaped spellings.
  // In valid JSON every colon outside strings introduces exactly one object member.
  let members = 0;
  let quoted = false;
  for (let i = 0; i < json.length; i++) {
    if (json[i] === "\\") i++;
    else if (json[i] === '"') quoted = !quoted;
    else if (!quoted && json[i] === ":") members++;
  }
  const pending = [parsed];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== "object") continue;
    const children: unknown[] = Object.values(value);
    if (!Array.isArray(value)) members -= children.length;
    for (const child of children) pending.push(child);
  }
  if (members !== 0) throw new SyntaxError("Duplicate JSON member");
  return parsed;
}

export function parseDocumentProgram(json: string): DocumentProgram {
  if (typeof json !== "string") fail("invalid_program");
  if (json.length > limits.programBytes || bytes(json) > limits.programBytes) fail("program_limit");
  let parsed: unknown;
  try {
    parsed = parseUniqueJson(json);
  } catch {
    return fail("invalid_program");
  }
  const program = record(parsed);
  if (
    Object.keys(program).length !== 2 ||
    program.apiVersion !== 1 ||
    !Array.isArray(program.steps) ||
    program.steps.length === 0
  )
    fail("invalid_program");
  if (program.steps.length > limits.steps) fail("program_limit");
  const steps = program.steps.map((raw: unknown) => {
    const fields = record(raw);
    const step = parseStep(fields);
    if (Object.keys(fields).length !== Object.keys(step).length) fail("invalid_program");
    return step;
  });
  return { apiVersion: 1, steps };
}

function transform(step: Step, text: string, size: number, remaining: number): string {
  switch (step.op) {
    case "stripMarkdownHeadings":
      return text.replace(/^#{1,6}[ \t]+/gm, "");
    case "uppercase":
      return text.toUpperCase();
    case "lowercase":
      return text.toLowerCase();
    case "countLines": {
      const counts = new Map<string, number>();
      for (const line of text.split(/\r\n?|\n/)) {
        if (line.trim()) counts.set(line, (counts.get(line) ?? 0) + 1);
      }
      return Array.from(counts, ([line, count]) => count + " × " + line).join("\n");
    }
    case "jsonField": {
      let value: unknown;
      try {
        value = parseUniqueJson(text);
      } catch {
        return fail("invalid_input");
      }
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        !Object.hasOwn(value, step.field)
      )
        return fail("invalid_input");
      const field = (value as Record<string, unknown>)[step.field];
      if (typeof field !== "string" || !field.isWellFormed()) return fail("invalid_input");
      return field;
    }
    case "keepLines":
      return text
        .split(/\r\n?|\n/)
        .filter((line) => line.includes(step.contains))
        .join("\n");
    case "replace": {
      // Literal split/join avoids both pattern evaluation and replacement-string expansion.
      const parts = text.split(step.find);
      const projected = size + (parts.length - 1) * (bytes(step.with) - bytes(step.find));
      if (projected > limits.outputBytes) fail("output_limit");
      if (projected > remaining) fail("work_limit");
      return parts.join(step.with);
    }
  }
}

/** Work units count UTF-8 bytes consumed and produced at every step, including intermediates. */
export function runDocumentProgram(json: string, input: string, signal?: AbortSignal) {
  if (signal?.aborted) fail("aborted");
  const { steps } = parseDocumentProgram(json);
  if (typeof input !== "string") fail("invalid_input");
  if (input.length > limits.inputBytes) fail("input_limit");
  if (!input.isWellFormed()) fail("invalid_input");
  const inputBytes = bytes(input);
  if (inputBytes > limits.inputBytes) fail("input_limit");
  let text = input;
  let outputBytes = inputBytes;
  let workUnits = 0;
  for (const step of steps) {
    if (signal?.aborted) fail("aborted");
    workUnits += outputBytes;
    if (workUnits > limits.workUnits) fail("work_limit");
    text = transform(step, text, outputBytes, limits.workUnits - workUnits);
    outputBytes = bytes(text);
    if (outputBytes > limits.outputBytes) fail("output_limit");
    workUnits += outputBytes;
    if (workUnits > limits.workUnits) fail("work_limit");
  }
  if (signal?.aborted) fail("aborted");
  return { text, usage: { steps: steps.length, inputBytes, outputBytes, workUnits } };
}
