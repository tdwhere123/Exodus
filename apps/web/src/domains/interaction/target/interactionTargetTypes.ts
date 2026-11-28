import { ChatAttachmentId } from "@exodus/contracts/content";
import {
  BotId,
  ConversationId,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "@exodus/contracts/protocol/identity";
import { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const strict = { onExcessProperty: "error" } as const;
const Target = Schema.Struct({ conversationId: ConversationId });
export type InteractionTarget = typeof Target.Type;

const Attachment = Schema.Struct({
  id: ChatAttachmentId,
  name: TrimmedNonEmptyString,
  mimeType: TrimmedNonEmptyString,
  sizeBytes: NonNegativeInt,
});
export type DraftAttachmentRef = typeof Attachment.Type;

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
  botId: Schema.optionalKey(Schema.toType(BotId)),
  label: OptionalText,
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
  "botMention",
  "composer-mention",
]);

interface EditorNode {
  readonly type: typeof EditorNodeType.Type;
  readonly attrs?: typeof EditorAttributes.Type;
  readonly content?: readonly EditorNode[];
  readonly marks?: readonly (typeof EditorMark.Type)[];
  readonly text?: string;
}

const EditorNode: Schema.Codec<EditorNode> = Schema.Struct({
  type: EditorNodeType,
  attrs: Schema.optionalKey(EditorAttributes),
  content: Schema.optionalKey(
    Schema.Array(Schema.suspend((): Schema.Codec<EditorNode> => EditorNode)),
  ),
  marks: Schema.optionalKey(Schema.Array(EditorMark)),
  text: Schema.optionalKey(Schema.String),
});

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
  updatedAtMs: NonNegativeInt,
});
export type ConversationDraft = typeof Draft.Type;

const DraftCollection = Schema.Struct({
  version: Schema.Literal(1),
  drafts: Schema.Array(Draft).check(
    Schema.makeFilter(
      (drafts) => new Set(drafts.map((draft) => draft.conversationId)).size === drafts.length,
      { expected: "unique conversation IDs" },
    ),
  ),
});

export const decodeConversationDraft = Schema.decodeUnknownSync(Draft, strict);
export const decodeDraftCollection = Schema.decodeUnknownSync(DraftCollection, strict);
export const decodeInteractionTarget = Schema.decodeUnknownSync(Target, strict);
const ExplicitTargetReason = Schema.Literals(["user-select", "composer-focus", "command"]);
export type ExplicitTargetReason = typeof ExplicitTargetReason.Type;
export const decodeExplicitTargetReason = Schema.decodeUnknownSync(ExplicitTargetReason);
