import * as Schema from "effect/Schema";
import { strictCommandStruct } from "../../protocol/command/primitives.ts";
import {
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  ObservationEventId,
  ObservationSubscriptionId,
  RequestId,
  WorkAttemptId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";
import {
  SourcePageCursor,
  SourceReadResult,
  SourceRevisionRef,
} from "../../source/catalog/sources.ts";
import {
  CancelWorkPayload,
  WorkAttemptPhase,
  WorkAttemptTerminalOutcome,
  WorkCancelCommand,
  WorkWaitingReason,
} from "../item/work.ts";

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
export const MatterSuggestion = Schema.Struct({
  progress: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
  next: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
});

export const MatterDraft = strictCommandStruct({
  text: MatterText,
  sources: Schema.Array(SourceRevisionRef).check(Schema.isMaxLength(64)),
  documentIds: Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(64)),
});
export type MatterDraft = typeof MatterDraft.Type;

const target = { matterId, expectedVersion: PositiveInt, requestId: RequestId };
export const MatterReadFields = Schema.Array(
  Schema.Literals(["title", "goal", "decisions", "progress", "next", "questions"]),
).check(Schema.isMinLength(1), Schema.isMaxLength(6));
const collaboration = {
  botId: BotId,
  readFields: MatterReadFields,
  appendProgress: Schema.Boolean,
  replaceNext: Schema.Boolean,
};
const collaborationChange = Schema.Struct({
  changeId: TrimmedNonEmptyString,
  botId: BotId,
  collaborationId: TrimmedNonEmptyString,
  basedOnVersion: PositiveInt,
  version: PositiveInt,
  progress: Schema.NullOr(note),
  next: Schema.NullOr(note),
  beforeProgress: note,
  beforeNext: note,
  occurredAt: Schema.String,
});
// Coordinates belong to one version of the owner's draft. No source identity leaks after revocation.
const unavailableIndex = NonNegativeInt.check(Schema.isLessThan(64));
export const MatterChange = Schema.Union([
  strictCommandStruct({ ...target, action: Schema.Literal("collaborate"), ...collaboration }),
  strictCommandStruct({ ...target, action: Schema.Literal("revokeCollaboration"), botId: BotId }),
  strictCommandStruct({
    action: Schema.Literal("organize"),
    requestId: RequestId,
    draft: MatterDraft,
  }),
  strictCommandStruct({ ...target, action: Schema.Literal("edit"), draft: MatterDraft }),
  strictCommandStruct({
    ...target,
    action: Schema.Literal("linkEvidence"),
    source: SourceRevisionRef,
  }),
  strictCommandStruct({
    ...target,
    action: Schema.Literal("unlinkEvidence"),
    source: SourceRevisionRef,
  }),
  strictCommandStruct({ ...target, action: Schema.Literal("unlinkEvidence"), unavailableIndex }),
  strictCommandStruct({
    ...target,
    action: Schema.Literal("editText"),
    text: MatterText,
    source: Schema.optionalKey(SourceRevisionRef),
    addDocumentId: Schema.optionalKey(TrimmedNonEmptyString),
    removeDocumentId: Schema.optionalKey(TrimmedNonEmptyString),
    removeUnavailableDocumentIndex: Schema.optionalKey(unavailableIndex),
  }).check(
    Schema.makeFilter(
      ({ addDocumentId, removeDocumentId, removeUnavailableDocumentIndex }) =>
        [addDocumentId, removeDocumentId, removeUnavailableDocumentIndex].filter(
          (value) => value !== undefined,
        ).length <= 1,
    ),
  ),
  strictCommandStruct({ ...target, action: Schema.Literal("status"), status }),
  strictCommandStruct({
    ...target,
    action: Schema.Literal("acknowledgeResult"),
    attemptId: WorkAttemptId,
    result: Schema.NullOr(SourceRevisionRef),
  }),
  strictCommandStruct({
    ...target,
    action: Schema.Literal("share"),
    botId: BotId,
    text: MatterText,
    documentIds: Schema.optionalKey(MatterDraft.fields.documentIds),
  }),
  strictCommandStruct({ ...target, action: Schema.Literal("revoke"), botId: BotId }),
  strictCommandStruct({
    ...target,
    action: Schema.Literal("review"),
    botId: BotId,
    snapshotId: TrimmedNonEmptyString,
    decision: Schema.Literals(["accept", "dismiss"]),
  }),
  strictCommandStruct({ ...target, action: Schema.Literal("undo") }),
]);
export type MatterChange = typeof MatterChange.Type;
export const MatterChangeResult = Schema.Struct({ matterId, version: PositiveInt });
export type MatterChangeResult = typeof MatterChangeResult.Type;

export const MatterQuery = Schema.Union([
  strictCommandStruct({
    action: Schema.Literal("readWorkResult"),
    matterId,
    attemptId: WorkAttemptId,
    result: SourceRevisionRef,
    cursor: Schema.NullOr(SourcePageCursor),
  }),
  strictCommandStruct({ action: Schema.Literal("workResults"), matterId }),
  strictCommandStruct({ action: Schema.Literal("evidenceMatters"), source: SourceRevisionRef }),
  strictCommandStruct({
    action: Schema.Literal("receipts"),
    sources: Schema.Array(SourceRevisionRef).check(Schema.isMaxLength(256)),
  }),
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
  pendingSuggestions: Schema.optionalKey(PositiveInt),
});
export type MatterCard = typeof card.Type;
export const MatterQueryResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("readWorkResult"), page: SourceReadResult }),
  Schema.Struct({
    kind: Schema.Literal("workResults"),
    items: Schema.Array(
      Schema.Struct({
        workItemId: WorkItemId,
        attemptId: WorkAttemptId,
        ordinal: PositiveInt,
        outcome: WorkAttemptTerminalOutcome,
        archived: Schema.Boolean,
        matterVersion: PositiveInt,
        documents: Schema.optionalKey(
          Schema.Array(
            Schema.Union([
              Schema.Struct({ kind: Schema.Literal("unavailable") }),
              Schema.Struct({
                kind: Schema.Literal("available"),
                ...ref.fields,
                digest: TrimmedNonEmptyString,
              }),
            ]),
          ),
        ),
        result: Schema.NullOr(SourceRevisionRef),
        unavailable: Schema.Boolean,
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("evidenceMatters"),
    items: Schema.Array(Schema.Struct({ matterId, title: line, version: PositiveInt })),
  }),
  Schema.Struct({
    kind: Schema.Literal("receipts"),
    items: Schema.Array(
      Schema.Struct({
        matterId,
        version: PositiveInt,
        source: SourceRevisionRef,
        title: line,
        goal: note,
        next: note,
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("preview"), draft: MatterDraft }),
  Schema.Struct({ kind: Schema.Literal("list"), items: Schema.Array(card) }),
  Schema.Struct({
    kind: Schema.Literal("open"),
    card,
    canRequestWork: Schema.optionalKey(Schema.Boolean),
    unavailableDocumentIndices: Schema.optionalKey(Schema.Array(unavailableIndex)),
    workControl: Schema.optionalKey(
      Schema.Struct({
        kind: Schema.Literal("workControl"),
        items: Schema.Array(
          Schema.Struct({
            workItemId: WorkItemId,
            attemptId: Schema.NullOr(WorkAttemptId),
            phase: Schema.NullOr(WorkAttemptPhase),
            status: Schema.Literals(["open", "running", "waiting"]),
            waitingReason: Schema.NullOr(WorkWaitingReason),
            control: Schema.Literals(["allowed", "blocked"]),
            stop: Schema.Struct({
              command: Schema.Literal(WorkCancelCommand),
              payload: CancelWorkPayload,
            }),
          }),
        ),
      }),
    ),
    collaborations: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          collaborationId: TrimmedNonEmptyString,
          ...collaboration,
        }),
      ),
    ),
    collaborationChanges: Schema.optionalKey(Schema.Array(collaborationChange)),
    text: MatterText,
    sources: MatterDraft.fields.sources,
    evidence: Schema.Array(
      Schema.Union([
        Schema.Struct({
          source: SourceRevisionRef,
          subscriptionId: ObservationSubscriptionId,
          eventId: ObservationEventId,
        }),
        Schema.Struct({ unavailableIndex }),
      ]),
    ),
    discussions: Schema.Array(
      Schema.Struct({
        source: SourceRevisionRef,
        conversationId: ConversationId,
        messageId: TrimmedNonEmptyString,
        bindingId: Schema.optionalKey(BindingId),
        turnItemId: Schema.optionalKey(TurnItemId),
      }),
    ),
    shares: Schema.Array(
      Schema.Struct({
        botId: BotId,
        snapshotId: TrimmedNonEmptyString,
        text: MatterText,
        suggestion: Schema.NullOr(MatterSuggestion),
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("unavailable") }),
]);
export type MatterQueryResult = typeof MatterQueryResult.Type;
