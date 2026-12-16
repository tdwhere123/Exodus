import * as Schema from "effect/Schema";
import { strictCommandStruct } from "../protocol/command/primitives.ts";

const resource = strictCommandStruct({
  name: Schema.String.check(
    Schema.isPattern(/^assets\/[a-zA-Z0-9_-]{1,100}\.(png|jpg|webp|txt|csv)$/),
  ),
  base64: Schema.NonEmptyString,
});
// A static view carries only explicit display data. No provider state, executable or binding.
const view = strictCommandStruct({
  kind: Schema.Literals(["table", "bars"]),
  values: Schema.Array(Schema.Finite).check(Schema.isMaxLength(256)),
});
export const PortableDocument = strictCommandStruct({
  version: Schema.Literal(1),
  markdown: Schema.String,
  resources: Schema.Array(resource).check(Schema.isMaxLength(64)),
  views: Schema.Array(view).check(Schema.isMaxLength(32)),
});
export type PortableDocument = typeof PortableDocument.Type;
export const DocumentTransfer = Schema.Union([
  strictCommandStruct({ action: Schema.Literal("unpack"), json: Schema.String }),
  strictCommandStruct({
    action: Schema.Literals(["preflight", "export"]),
    format: Schema.Literals(["markdown", "package", "html", "pdf", "docx"]),
    document: PortableDocument,
  }),
]);
export type DocumentTransfer = typeof DocumentTransfer.Type;
const report = {
  missing: Schema.Array(Schema.String),
  degraded: Schema.Array(Schema.String),
  required: Schema.Array(Schema.Literals(["chrome", "pandoc"])),
};
export const DocumentTransferResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unpacked"), document: PortableDocument }),
  Schema.Struct({ kind: Schema.Literal("preflight"), ...report }),
  Schema.Struct({
    kind: Schema.Literal("exported"),
    ...report,
    files: Schema.Array(Schema.Struct({ name: Schema.String, base64: Schema.String })),
  }),
  Schema.Struct({ kind: Schema.Literals(["failed", "invalid"]) }),
]);
export type DocumentTransferResult = typeof DocumentTransferResult.Type;
