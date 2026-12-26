import * as Schema from "effect/Schema";
import { RichBadgeNodeSchema, RichTextNodeSchema } from "../content/rich/primitives.ts";
import { strictCommandStruct } from "../protocol/command/primitives.ts";
import { BotId, ConversationId } from "../protocol/identity/ids.ts";
import { RunId } from "../protocol/identity/baseSchemas.ts";

const id = Schema.String.check(Schema.isBetweenLength(1, 128));
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const json = Schema.String.check(Schema.isBetweenLength(1, 65536));
const service = Schema.Struct({ name: id, major: Schema.Int.check(Schema.isGreaterThan(0)) });
const presentation = {
  runtime: Schema.optionalKey(Schema.Literal("quickjs")),
  component: Schema.optionalKey(Schema.Literals(["badge", "text"])),
};
const capabilities = {
  ...presentation,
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
  grantValidFrom: Schema.optionalKey(Schema.Record(Schema.String, revision)),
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
  acceptScript: Schema.optionalKey(Schema.Literal(true)),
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

const candidate = {
  ...presentation,
  id,
  digest,
  title: Schema.String,
  version: Schema.String,
  source: Schema.Literals(["local", "personal", "bundled", "registry"]),
  provides: service,
  permissions: Schema.Array(Schema.Literals(["selection", "manualInput", "observationSummary"])),
};
const evidence = { tests: Schema.Int, workUnits: Schema.Int };
const catalogSources = Schema.Array(
  Schema.Struct({
    origin: Schema.String,
    status: Schema.Literals(["not_refreshed", "refreshed", "partial", "unavailable"]),
    failures: Schema.Array(
      Schema.Struct({ id, version: Schema.String, digest, reason: Schema.String }),
    ),
  }),
);
const status = Schema.Literals(["pending", "approved", "rejected"]);
const rejected = Schema.Struct({ kind: Schema.Literal("rejected"), reason: Schema.String });
export const ExtensionAssistantInput = Schema.Union([
  strictCommandStruct({
    action: Schema.Literal("search"),
    query: Schema.String.check(Schema.isMaxLength(128)),
  }),
  strictCommandStruct({ action: Schema.Literal("request"), id, digest }),
  strictCommandStruct({ action: Schema.Literal("draft"), json }),
]);
export type ExtensionAssistantInput = typeof ExtensionAssistantInput.Type;
export const ExtensionAssistantResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("matches"),
    items: Schema.Array(Schema.Struct(candidate)),
    more: Schema.Boolean,
    sources: catalogSources,
    example: Schema.optionalKey(json),
  }),
  Schema.Struct({ kind: Schema.Literal("requested"), requestId: id, digest, status, ...evidence }),
  rejected,
]);
export type ExtensionAssistantResult = typeof ExtensionAssistantResult.Type;
export const ExtensionInstallRequest = Schema.Struct({
  ...candidate,
  ...evidence,
  requestId: id,
  botId: BotId,
  conversationId: ConversationId,
  runId: RunId,
  createdAt: Schema.String,
  status,
  expectedRevision: revision,
  json,
  origin: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
});
export type ExtensionInstallRequest = typeof ExtensionInstallRequest.Type;

export const DocumentExtensionRequest = Schema.Union([
  strictCommandStruct({
    action: Schema.Literal("requests"),
    pendingOnly: Schema.optionalKey(Schema.Literal(true)),
    requestId: Schema.optionalKey(id),
    runId: Schema.optionalKey(RunId),
    conversationId: Schema.optionalKey(ConversationId),
    before: Schema.optionalKey(id),
  }),
  strictCommandStruct({
    action: Schema.Literal("decide"),
    requestId: id,
    digest,
    decision: Schema.Literals(["approve", "reject"]),
    ...acceptance,
  }),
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
  Schema.Struct({
    kind: Schema.Literal("pendingRequests"),
    items: Schema.Array(
      Schema.Struct({
        requestId: id,
        botId: BotId,
        conversationId: ConversationId,
        runId: RunId,
        createdAt: Schema.String,
        title: Schema.String,
        version: Schema.String,
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("requests"),
    items: Schema.Array(ExtensionInstallRequest),
    current: Schema.optionalKey(DocumentExtensionState),
    more: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("decision"),
    requestId: id,
    status: Schema.Literals(["approved", "rejected"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("preview"),
    text: Schema.String,
    workUnits: Schema.Int,
    component: Schema.optionalKey(Schema.Union([RichBadgeNodeSchema, RichTextNodeSchema])),
  }),
  Schema.Struct({
    kind: Schema.Literal("catalog"),
    extensions: Schema.Array(DocumentExtensionState),
    sources: Schema.optionalKey(catalogSources),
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
  rejected,
]);
export type DocumentExtensionResponse = typeof DocumentExtensionResponse.Type;
