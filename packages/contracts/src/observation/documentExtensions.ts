import * as Schema from "effect/Schema";
import { strictCommandStruct } from "../protocol/command/primitives.ts";
import { BotId } from "../protocol/identity/ids.ts";

const id = Schema.String.check(Schema.isBetweenLength(1, 128));
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const json = Schema.String.check(Schema.isBetweenLength(1, 65536));
const service = Schema.Struct({ name: id, major: Schema.Int.check(Schema.isGreaterThan(0)) });
const capabilities = {
  provides: service,
  requires: Schema.optionalKey(service),
  view: Schema.optionalKey(Schema.Literals(["text", "lines"])),
};

export const DocumentExtensionState = Schema.Struct({
  id,
  revision,
  installedDigest: Schema.NullOr(digest),
  enabled: Schema.Boolean,
  botIds: Schema.Array(BotId),
  releases: Schema.Array(
    Schema.Struct({
      ...capabilities,
      source: Schema.Literals(["local", "personal", "bundled", "registry"]),
      origin: Schema.optionalKey(Schema.String),
      navigation: Schema.optionalKey(Schema.Literal(true)),
      preview: Schema.optionalKey(Schema.Literal(true)),
      summary: Schema.optionalKey(Schema.Literal(true)),
      author: Schema.optionalKey(Schema.String),
      title: Schema.String,
      version: Schema.String,
      digest,
      withdrawn: Schema.Boolean,
    }),
  ),
});
export type DocumentExtensionState = typeof DocumentExtensionState.Type;

const base = { id, expectedRevision: revision };
const acceptance = {
  acceptPreview: Schema.optionalKey(Schema.Literal(true)),
  acceptSummary: Schema.optionalKey(Schema.Literal(true)),
};
export const DocumentRegistryChange = Schema.Union([
  strictCommandStruct({
    ...base,
    action: Schema.Literal("installLocal"),
    ...acceptance,
    json,
    digest,
  }),
  strictCommandStruct({ ...base, action: Schema.Literal("publish"), json, digest }),
  strictCommandStruct({ ...base, action: Schema.Literal("install"), digest, ...acceptance }),
  strictCommandStruct({ ...base, action: Schema.Literal("withdraw"), digest }),
  strictCommandStruct({ ...base, action: Schema.Literals(["enable", "disable", "uninstall"]) }),
  strictCommandStruct({ ...base, action: Schema.Literals(["grant", "revoke"]), botId: BotId }),
]);
export type DocumentRegistryChange = typeof DocumentRegistryChange.Type;

export const DocumentExtensionRequest = Schema.Union([
  strictCommandStruct({
    ...base,
    action: Schema.Literal("preview"),
    provider: Schema.optionalKey(strictCommandStruct({ id, digest, revision })),
    digest,
    text: Schema.String.check(Schema.isBetweenLength(1, 4096)),
  }),
  strictCommandStruct({ action: Schema.Literal("list") }),
  strictCommandStruct({ action: Schema.Literal("discover") }),
  strictCommandStruct({ action: Schema.Literal("inspect"), json }),
  strictCommandStruct({ action: Schema.Literal("export"), digest }),
  DocumentRegistryChange,
]);
export type DocumentExtensionRequest = typeof DocumentExtensionRequest.Type;
export const DocumentExtensionResponse = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("preview"), text: Schema.String, workUnits: Schema.Int }),
  Schema.Struct({
    kind: Schema.Literal("catalog"),
    extensions: Schema.Array(DocumentExtensionState),
  }),
  Schema.Struct({ kind: Schema.Literal("package"), json }),
  Schema.Struct({
    kind: Schema.Literal("trial"),
    ...capabilities,
    preview: Schema.optionalKey(Schema.Literal(true)),
    summary: Schema.optionalKey(Schema.Literal(true)),
    id,
    digest,
    title: Schema.String,
    version: Schema.String,
    passed: Schema.Boolean,
    tests: Schema.Int,
    workUnits: Schema.Int,
  }),
  Schema.Struct({ kind: Schema.Literal("rejected"), reason: Schema.String }),
]);
export type DocumentExtensionResponse = typeof DocumentExtensionResponse.Type;
