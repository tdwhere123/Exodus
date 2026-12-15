import * as Schema from "effect/Schema";
import { strictCommandStruct } from "../../protocol/command/primitives.ts";
import { PositiveInt, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import { BotId, RequestId } from "../../protocol/identity/ids.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";

const line = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
const note = Schema.String.check(Schema.isMaxLength(8192));
const matterId = TrimmedNonEmptyString;
const status = Schema.Literals(["active", "paused", "completed", "ongoing"]);
export const MatterText = strictCommandStruct({
  title: line,
  goal: note,
  decisions: note,
  progress: note,
  next: note,
  questions: Schema.Array(line).check(Schema.isMaxLength(32)),
});
export type MatterText = typeof MatterText.Type;

export const MatterDraft = strictCommandStruct({
  text: MatterText,
  sources: Schema.Array(SourceRevisionRef).check(Schema.isMaxLength(64)),
  documentIds: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(64)),
});
export type MatterDraft = typeof MatterDraft.Type;

const target = { matterId, expectedVersion: PositiveInt, requestId: RequestId };
export const MatterChange = Schema.Union([
  strictCommandStruct({
    action: Schema.Literal("organize"),
    requestId: RequestId,
    draft: MatterDraft,
  }),
  strictCommandStruct({ ...target, action: Schema.Literal("edit"), draft: MatterDraft }),
  strictCommandStruct({ ...target, action: Schema.Literal("status"), status }),
  strictCommandStruct({
    ...target,
    action: Schema.Literal("share"),
    botId: BotId,
    text: MatterText,
    documentIds: Schema.optionalKey(MatterDraft.fields.documentIds),
  }),
  strictCommandStruct({ ...target, action: Schema.Literal("revoke"), botId: BotId }),
  strictCommandStruct({ ...target, action: Schema.Literal("undo") }),
]);
export type MatterChange = typeof MatterChange.Type;
export const MatterChangeResult = Schema.Struct({ matterId, version: PositiveInt });
export type MatterChangeResult = typeof MatterChangeResult.Type;

export const MatterQuery = Schema.Union([
  strictCommandStruct({ action: Schema.Literal("preview"), draft: MatterDraft }),
  strictCommandStruct({
    action: Schema.Literal("list"),
    botId: Schema.optionalKey(BotId),
    history: Schema.Boolean,
  }),
  strictCommandStruct({
    action: Schema.Literal("open"),
    matterId,
    botId: Schema.optionalKey(BotId),
  }),
]);
export type MatterQuery = typeof MatterQuery.Type;
const ref = Schema.Struct({ documentId: TrimmedNonEmptyString, title: Schema.NonEmptyString });
const card = Schema.Struct({
  matterId,
  version: PositiveInt,
  status,
  title: line,
  questions: MatterText.fields.questions,
  updatedAt: Schema.String,
  outputs: Schema.Array(ref),
});
export type MatterCard = typeof card.Type;
export const MatterQueryResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("preview"), draft: MatterDraft }),
  Schema.Struct({ kind: Schema.Literal("list"), items: Schema.Array(card) }),
  Schema.Struct({
    kind: Schema.Literal("open"),
    card,
    text: MatterText,
    sources: MatterDraft.fields.sources,
    sharedWith: Schema.Array(BotId),
  }),
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
]);
export type MatterQueryResult = typeof MatterQueryResult.Type;
