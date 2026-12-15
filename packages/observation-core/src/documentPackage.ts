import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { parseDocumentProgram, parseUniqueJson, runDocumentProgram } from "./documentProgram.ts";
import type { DocumentServiceManifest } from "./extension.ts";

export const DOCUMENT_PACKAGE_BYTES = 64 * 1024;
const text = Schema.String.check(Schema.makeFilter((value) => value.isWellFormed()));
const sample = text.check(Schema.isBetweenLength(1, 4096));
// The wire format is UTF-8 text. Service identity and protocol versions are
// author-owned. The Host interprets only the bounded program and input grants.
const service = Schema.Struct({
  name: Schema.String.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/),
  ),
  major: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(65535)),
});
const envelope = Schema.Struct({
  manifest: Schema.Struct({
    apiVersion: Schema.Literal(1),
    id: Schema.String.check(
      Schema.isMaxLength(128),
      Schema.isPattern(/^(?:exodus\.markdown|(?!exodus\.)[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+)$/),
    ),
    version: Schema.String.check(
      Schema.isMaxLength(32),
      Schema.isPattern(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/),
    ),
    provides: service,
    input: Schema.Union([Schema.Literal("document"), service]),
  }),
  view: Schema.optionalKey(Schema.Literals(["text", "lines"])),
  navigation: Schema.optionalKey(Schema.Literal(true)),
  author: Schema.optionalKey(
    text.check(
      Schema.isTrimmed(),
      Schema.isBetweenLength(1, 64),
      Schema.isPattern(/^[^\p{Cc}\p{Cf}]+$/u),
    ),
  ),
  title: text.check(
    Schema.isTrimmed(),
    Schema.isBetweenLength(1, 96),
    Schema.isPattern(/^[^\p{Cc}\p{Cf}]+$/u),
  ),
  permissions: Schema.Union([
    Schema.Tuple([Schema.Literal("selection")]),
    Schema.Tuple([Schema.Literal("selection"), Schema.Literal("manualInput")]),
    Schema.Tuple([Schema.Literal("selection"), Schema.Literal("observationSummary")]),
    Schema.Tuple([
      Schema.Literal("selection"),
      Schema.Literal("manualInput"),
      Schema.Literal("observationSummary"),
    ]),
  ]),
  program: Schema.Json,
  tests: Schema.Array(Schema.Struct({ input: sample, expected: sample })).check(
    Schema.isBetweenLength(1, 8),
  ),
});

export type DocumentPackage = Omit<typeof envelope.Type, "program"> & {
  readonly manifest: DocumentServiceManifest;
  readonly program: ReturnType<typeof parseDocumentProgram>;
};

const decode = Schema.decodeUnknownOption(envelope, { onExcessProperty: "error" });

export function documentCapabilities({
  permissions,
  manifest,
  view,
}: Pick<DocumentPackage, "permissions" | "manifest" | "view">) {
  return {
    provides: manifest.provides,
    ...(manifest.input !== "document" ? { requires: manifest.input } : {}),
    ...(view ? { view } : {}),
    ...(permissions[1] === "manualInput" ? { preview: true as const } : {}),
    ...(permissions.at(-1) === "observationSummary" ? { summary: true as const } : {}),
  };
}

function validate(value: unknown): DocumentPackage {
  const decoded = decode(value);
  if (Option.isNone(decoded)) throw new TypeError("Invalid document package");
  const { input, provides } = decoded.value.manifest;
  if (input !== "document" && input.name === provides.name && input.major === provides.major)
    throw new TypeError("A service cannot consume itself");
  if (input !== "document" && decoded.value.permissions.at(-1) === "observationSummary")
    throw new TypeError("Monitor titles require direct input");
  const program = parseDocumentProgram(JSON.stringify(decoded.value.program));
  return { ...decoded.value, program };
}

function checkSize(json: string) {
  if (typeof json !== "string") throw new TypeError("Invalid document package");
  if (
    json.length > DOCUMENT_PACKAGE_BYTES ||
    new TextEncoder().encode(json).byteLength > DOCUMENT_PACKAGE_BYTES
  ) {
    throw new RangeError("Document package exceeds 64 KiB");
  }
}

/** Build local data only. Passing the examples grants no permission to read a document. */
export function buildDocumentPackage(input: DocumentPackage): string {
  const json = JSON.stringify(validate(input));
  checkSize(json);
  return json;
}

export function parseDocumentPackage(json: string): DocumentPackage {
  checkSize(json);
  let value: unknown;
  try {
    value = parseUniqueJson(json);
  } catch {
    throw new TypeError("Invalid document package");
  }
  return validate(value);
}

/** Version 1 accepts a direct service or one explicitly pinned upstream.
 * Reject unresolved dependencies before a worker receives any user material. */
export function acceptsServiceInput(
  consumer: DocumentServiceManifest,
  upstream?: DocumentServiceManifest,
) {
  const input = consumer.input;
  if (input === "document") return upstream === undefined;
  return (
    upstream?.input === "document" &&
    upstream.id !== consumer.id &&
    upstream.provides.name === input.name &&
    upstream.provides.major === input.major
  );
}

/** Only embedded examples are available during trial. No selection or host handles are accepted. */
export function trialDocumentPackage(json: string, signal?: AbortSignal) {
  const pkg = parseDocumentPackage(json);
  const program = JSON.stringify(pkg.program);
  const tests = pkg.tests.map(({ input, expected }) => {
    const { text, usage } = runDocumentProgram(program, input, signal);
    return { passed: text === expected, usage };
  });
  return { passed: tests.every((test) => test.passed), tests };
}
