import { ChatAttachmentId, type ChatAttachment } from "@exodus/contracts/content";
import { MessageId, type MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  BotId,
  ConversationId,
  type EnvironmentId,
  NonNegativeInt,
  PositiveInt,
  type RequestId,
  type RoomId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AtomCommandResult } from "../../transport/rpc/index.ts";

const BOT_MENTION_NODE_NAME = "composer-bot-mention";

export interface KeyValueStoragePort {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
  /** Optional external/cross-tab storage change subscription. `key === null` means storage cleared. */
  readonly subscribe?: ((listener: (key: string | null) => void) => () => void) | undefined;
}

export type DraftSession =
  | "unknown"
  | "disconnected"
  | "unauthenticated"
  | {
      readonly environmentId: EnvironmentId;
      readonly localSubjectId: string;
      readonly canSend: boolean;
    };

export function draftOwnerKey(session: Extract<DraftSession, object>): string {
  return JSON.stringify([session.environmentId, session.localSubjectId]);
}

const strict = { onExcessProperty: "error" } as const;
const Target = Schema.Struct({ conversationId: ConversationId });
export type InteractionTarget = typeof Target.Type;

const Attachment = Schema.Struct({
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString,
  previewLabel: Schema.optionalKey(TrimmedNonEmptyString),
  mimeType: TrimmedNonEmptyString,
  sizeBytes: NonNegativeInt,
});
export type DraftAttachmentRef = typeof Attachment.Type;

export type UploadedComposerAttachment = Omit<DraftAttachmentRef, "id"> & {
  readonly attachmentId: ChatAttachmentId;
};

export type DraftAttachmentUpload = { readonly file: File } & (
  | { readonly status: "pending" | "uploading" }
  | {
      readonly status: "uploaded";
      readonly attachmentId: ChatAttachmentId;
      readonly environmentId: EnvironmentId;
    }
  | { readonly status: "failed"; readonly reason: "unavailable" | "prepare" | "upload" }
);

export function resolveComposerAttachments(
  attachments: readonly DraftAttachmentRef[],
  uploads: ReadonlyMap<ChatAttachmentId, DraftAttachmentUpload>,
  environmentId: EnvironmentId | null | undefined,
): readonly UploadedComposerAttachment[] | null {
  const uploaded: UploadedComposerAttachment[] = [];
  for (const { id, ...attachment } of attachments) {
    const upload = uploads.get(id);
    if (upload?.status !== "uploaded" || upload.environmentId !== environmentId) return null;
    uploaded.push({ attachmentId: upload.attachmentId, ...attachment });
  }
  return uploaded;
}

const SelectionRange = Schema.Struct({
  startLine: Schema.optionalKey(PositiveInt),
  endLine: Schema.optionalKey(PositiveInt),
}).check(
  Schema.makeFilter(
    ({ startLine, endLine }) =>
      startLine === undefined || endLine === undefined || startLine <= endLine,
    { expected: "ordered selection line bounds" },
  ),
);

const Selection = Schema.Struct({
  resource: ResourceRef,
  label: TrimmedNonEmptyString,
  excerpt: Schema.String,
  messageAnchor: Schema.optionalKey(TrimmedNonEmptyString),
  // Local-only address for a quote outside the currently loaded history window.
  messageLocation: Schema.optionalKey(
    Schema.Struct({ bindingId: BindingId, turnItemId: TurnItemId }),
  ),
  range: Schema.optionalKey(SelectionRange),
});
export type SelectionReference = typeof Selection.Type;

const OptionalText = Schema.optionalKey(Schema.String);
const EditorAttributes = Schema.Struct({
  level: Schema.optionalKey(PositiveInt),
  start: Schema.optionalKey(PositiveInt),
  checked: Schema.optionalKey(Schema.Boolean),
  dir: Schema.optionalKey(Schema.NullOr(Schema.Literals(["ltr", "rtl", "auto"]))),
  indent: OptionalText,
  space: OptionalText,
  marker: OptionalText,
  markerSpace: OptionalText,
  contentSpace: Schema.optionalKey(Schema.NullOr(Schema.String)),
  language: Schema.optionalKey(Schema.NullOr(Schema.String)),
  fence: OptionalText,
  close: OptionalText,
  prefix: OptionalText,
  source: OptionalText,
  path: OptionalText,
});

const EditorMark = Schema.Struct({
  type: Schema.Literals(["bold", "italic", "strike", "code", "underline", "link"]),
  attrs: Schema.optionalKey(
    Schema.Struct({
      href: Schema.optionalKey(
        Schema.String.check(
          Schema.makeFilter((href) => !/^\s*data:/i.test(href), { expected: "a link URL" }),
        ),
      ),
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});

const EditorNodeType = Schema.Literals([
  "paragraph",
  "text",
  "heading",
  "hardBreak",
  "blockquote",
  "horizontalRule",
  "codeBlock",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  BOT_MENTION_NODE_NAME,
  "composer-mention",
]);

interface EditorNode {
  readonly type: typeof EditorNodeType.Type;
  readonly attrs?: typeof EditorAttributes.Type | typeof BotMentionAttributes.Type;
  readonly content?: readonly EditorNode[];
  readonly marks?: readonly (typeof EditorMark.Type)[];
  readonly text?: string;
}

const BotMentionAttributes = Schema.Struct({
  botId: Schema.toType(BotId),
  label: Schema.String,
});

const EditorNode: Schema.Codec<EditorNode> = Schema.Struct({
  type: EditorNodeType,
  attrs: Schema.optionalKey(Schema.Union([EditorAttributes, BotMentionAttributes])),
  content: Schema.optionalKey(
    Schema.Array(Schema.suspend((): Schema.Codec<EditorNode> => EditorNode)),
  ),
  marks: Schema.optionalKey(Schema.Array(EditorMark)),
  text: Schema.optionalKey(Schema.String),
}).check(
  Schema.makeFilter(
    (node) =>
      (node.type === BOT_MENTION_NODE_NAME) === (node.attrs !== undefined && "botId" in node.attrs),
    { expected: "Bot mention attributes on a Bot mention node" },
  ),
);

const decodeEditorDocument = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("doc"),
    attrs: Schema.optionalKey(EditorAttributes),
    content: Schema.optionalKey(Schema.Array(EditorNode)),
  }),
  strict,
);
const RichDocument = Schema.Json.check(
  Schema.makeFilter((value) => Option.isSome(decodeEditorDocument(value)), {
    expected: "a rich-text document snapshot",
  }),
);

const Draft = Schema.Struct({
  version: Schema.Literal(1),
  conversationId: ConversationId,
  text: Schema.String,
  richDoc: Schema.optionalKey(RichDocument),
  attachments: Schema.Array(Attachment).check(
    Schema.makeFilter((refs) => new Set(refs.map((ref) => ref.id)).size === refs.length, {
      expected: "unique attachment IDs",
    }),
  ),
  selection: Schema.optionalKey(Schema.NullOr(Selection)),
  mainTarget: Schema.optionalKey(
    Schema.Struct({
      expectedVersion: Schema.NullOr(PositiveInt),
      matterId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
    }),
  ),
  roomRecipientBotIds: Schema.optionalKey(Schema.Array(BotId)),
  recordOnly: Schema.optionalKey(Schema.Boolean),
  replyToMessageId: Schema.optionalKey(Schema.NullOr(MessageId)),
  replyBotId: Schema.optionalKey(Schema.NullOr(BotId)),
  roomRecipientSelectionInvalid: Schema.optionalKey(Schema.Literal(true)),
  updatedAtMs: NonNegativeInt,
  revision: PositiveInt,
});
export type ConversationDraft = typeof Draft.Type;

const decodeDraft = Schema.decodeUnknownSync(Draft, strict);
const decodeRecipientBotId = Schema.decodeUnknownOption(BotId);

function decodeDraftRecipients(value: unknown): ConversationDraft {
  if (typeof value !== "object" || value === null || !("roomRecipientBotIds" in value)) {
    return decodeDraft(value);
  }
  const { roomRecipientBotIds, ...draft } = value;
  const ids = Array.isArray(roomRecipientBotIds)
    ? roomRecipientBotIds.flatMap((rawId: unknown) => {
        const id = decodeRecipientBotId(rawId);
        return Option.isSome(id) ? [id.value] : [];
      })
    : [];
  const invalid =
    roomRecipientBotIds !== undefined &&
    (!Array.isArray(roomRecipientBotIds) || ids.length !== roomRecipientBotIds.length);
  return decodeDraft({
    ...draft,
    ...(ids.length === 0 ? {} : { roomRecipientBotIds: [...new Set(ids)] }),
    ...(invalid ? { roomRecipientSelectionInvalid: true } : {}),
  });
}

export function decodeConversationDraft(value: unknown): ConversationDraft {
  const draft = decodeDraftRecipients(value);
  // A damaged direct reply must never silently route to the default coordinator.
  // Explicit null retains only the parent after the user removed delivery items.
  return draft.replyToMessageId &&
    draft.replyBotId === undefined &&
    !draft.roomRecipientBotIds?.length
    ? { ...draft, roomRecipientSelectionInvalid: true }
    : draft;
}

export const decodeInteractionTarget = Schema.decodeUnknownSync(Target, strict);
const ExplicitTargetReason = Schema.Literals(["user-select", "composer-focus", "command"]);
export type ExplicitTargetReason = typeof ExplicitTargetReason.Type;
export const decodeExplicitTargetReason = Schema.decodeUnknownSync(ExplicitTargetReason);

export interface FrozenComposerSubmission {
  readonly envelope: CommandEnvelope;
  readonly confirmedModelVersion?: number;
  readonly conversationId: ConversationId;
  readonly submittedDraft: ConversationDraft | undefined;
  readonly activeRunPresent: boolean;
  readonly pausedQueue: {
    readonly isPaused: boolean;
    readonly pauseVersion: number;
    readonly heldCount: number;
  };
  readonly heldQueueDisposition: MainHeldQueueDisposition | undefined;
  readonly steered: boolean;
}

/** A human send that the Host accepted, while its authoritative history row is in transit.
 * Presentation only: never an execution, read cursor, or replay authority. */
export interface AcceptedComposerHandoff {
  readonly requestId: RequestId;
  readonly messageId: string;
  readonly text: string;
  readonly attachments: readonly ChatAttachment[];
  /** Room handoffs only reconcile against this exact Room's published user messages. */
  readonly roomId?: RoomId;
  readonly replyToMessageId?: MessageId;
}

export type ComposerSendPhase =
  | "idle"
  | "sending"
  | "accepted_running"
  | "accepted_queued"
  | "error"
  | "unknown";

export type ComposerSendState =
  | { readonly phase: "idle" }
  | {
      readonly phase: "sending";
      readonly requestId: RequestId;
      readonly submission?: FrozenComposerSubmission;
    }
  | {
      readonly phase: "accepted_running";
      readonly requestId: RequestId;
      /** Keeps an accepted command pending until its own run reaches the live projection. */
      readonly compaction?: { readonly messageId: string; readonly expectedVersion: number };
    }
  | { readonly phase: "accepted_queued"; readonly requestId: RequestId }
  | {
      readonly phase: "error";
      readonly requestId: RequestId;
      readonly reason: string;
      readonly message?: string;
    }
  | {
      readonly phase: "unknown";
      readonly requestId: RequestId;
      readonly submission: FrozenComposerSubmission;
      readonly retryBlockedReason?: "storage_write_failed";
    };

export type ComposerSendReceiptClassification =
  | {
      readonly kind: "accepted_running";
      readonly accepted: true;
      readonly messageId?: string;
    }
  | {
      readonly kind: "accepted_queued";
      readonly accepted: true;
      readonly messageId?: string;
    }
  | {
      readonly kind: "error";
      readonly accepted: false;
      readonly reason: string;
      readonly message?: string;
    }
  | {
      readonly kind: "unknown";
      readonly accepted: false;
      readonly requestId?: RequestId;
    };

export type ComposerDispatchResult =
  | CommandReceipt
  | ComposerSendReceiptClassification
  | AtomCommandResult<CommandReceipt, unknown>;

export type ComposerDispatchHandler = (
  envelope: CommandEnvelope,
) => Promise<ComposerDispatchResult>;

export interface ComposerSendDispositionPromptState {
  readonly scopeKey: string;
  readonly pauseVersion: number;
  readonly submittedDraft: ConversationDraft | undefined;
}

export type ComposerSendEnvelopeBuildResult =
  | {
      readonly kind: "ready";
      readonly envelope: CommandEnvelope;
      readonly heldQueueDisposition: MainHeldQueueDisposition | undefined;
      readonly scopeKey: string;
    }
  | {
      readonly kind: "disposition_required";
      readonly pauseVersion: number;
      readonly heldCount: number;
      readonly scopeKey: string;
    }
  | { readonly kind: "stale_pause_version"; readonly scopeKey: string }
  | { readonly kind: "empty" };
