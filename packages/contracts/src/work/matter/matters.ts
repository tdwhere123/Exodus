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

// These commands manage the executing Main's own matters, never grants or shared copies.
// The manager is derived from execution credentials, not accepted in the command.
export const OwnMatterCommand = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("list"),
    status: Schema.optionalKey(status),
    title: Schema.optionalKey(line),
    afterMatterId: Schema.optionalKey(matterId),
  }),
  Schema.Struct({ action: Schema.Literal("read"), matterId }),
  Schema.Struct({ action: Schema.Literal("create"), text: Schema.Struct(MatterText.fields) }),
  Schema.Struct({
    action: Schema.Literal("update"),
    matterId,
    expectedVersion: PositiveInt,
    title: Schema.optionalKey(MatterText.fields.title),
    goal: Schema.optionalKey(MatterText.fields.goal),
    decisions: Schema.optionalKey(MatterText.fields.decisions),
    appendProgress: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
    next: Schema.optionalKey(MatterText.fields.next),
    questions: Schema.optionalKey(MatterText.fields.questions),
  }),
  Schema.Struct({
    action: Schema.Literal("setStatus"),
    matterId,
    expectedVersion: PositiveInt,
    // Only a human can reopen a paused or finished matter.
    status: Schema.Literals(["ongoing", "paused", "completed"]),
  }),
]);
export type OwnMatterCommand = typeof OwnMatterCommand.Type;
export const OwnMatterFocusCommand = Schema.Struct({
  action: Schema.Literal("focusNext"),
  matterId,
  expectedVersion: PositiveInt,
});
export type OwnMatterFocusCommand = typeof OwnMatterFocusCommand.Type;
export const OwnMatterFocusResult = Schema.Struct({
  matterId,
  version: PositiveInt,
  focusRequested: Schema.Literal(true),
});
export const OwnMatterRecord = Schema.Struct({
  matterId,
  version: PositiveInt,
  status,
  title: MatterText.fields.title,
  text: Schema.NullOr(MatterText),
});
export type OwnMatterRecord = typeof OwnMatterRecord.Type;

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
        responsibleBotId: Schema.NullOr(BotId),
        isCurrentAttempt: Schema.Boolean,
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
