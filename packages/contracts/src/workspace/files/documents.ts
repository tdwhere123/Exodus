import * as Schema from "effect/Schema";
import { strictCommandStruct } from "../../protocol/command/primitives.ts";
import { ProjectId } from "../../protocol/identity/baseSchemas.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import { FileContentRevision } from "./collaboration.ts";

const documentId = Schema.NonEmptyString;
const { digest, mtimeNs } = FileContentRevision.fields;

export const WorkbenchDocument = Schema.Struct({
  documentId,
  ownerBotId: BotId,
  title: Schema.NonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  updatedAt: Schema.String,
  recoveryRequired: Schema.optionalKey(Schema.Literal(true)),
  sharedWith: Schema.Array(BotId),
});
export type WorkbenchDocument = typeof WorkbenchDocument.Type;

// A Bot filter narrows the human's view. It never establishes the caller's identity.
export const WorkbenchDocumentCommand = Schema.Union([
  strictCommandStruct({ action: Schema.Literal("list"), botId: Schema.optionalKey(BotId) }),
  strictCommandStruct({
    action: Schema.Literals(["read", "reveal"]),
    documentId,
    botId: Schema.optionalKey(BotId),
  }),
  strictCommandStruct({
    action: Schema.Literal("create"),
    botId: BotId,
    name: Schema.NonEmptyString,
    contents: Schema.String,
    projectId: Schema.optionalKey(ProjectId),
  }),
  strictCommandStruct({
    action: Schema.Literal("edit"),
    documentId,
    contents: Schema.String,
    expectedDigest: digest,
    expectedMtimeNs: mtimeNs,
  }),
  strictCommandStruct({ action: Schema.Literals(["share", "revoke"]), documentId, botId: BotId }),
]);
export type WorkbenchDocumentCommand = typeof WorkbenchDocumentCommand.Type;

export const WorkbenchDocumentResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list"), documents: Schema.Array(WorkbenchDocument) }),
  Schema.Struct({
    kind: Schema.Literals(["saved", "read"]),
    document: WorkbenchDocument,
    digest,
    mtimeNs,
    contents: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literals(["ok", "denied", "missing", "conflict", "failed", "invalid"]),
  }),
]);
export type WorkbenchDocumentResult = typeof WorkbenchDocumentResult.Type;

// The selected Host inspects an existing folder, or the parent of a proposed new folder.
const folderChoice = {
  path: Schema.NonEmptyString,
  childName: Schema.optionalKey(Schema.NonEmptyString),
};
export const WorkbenchFolderCommand = Schema.Union([
  strictCommandStruct({ action: Schema.Literal("inspect"), ...folderChoice }),
  strictCommandStruct({
    action: Schema.Literal("confirm"),
    ...folderChoice,
    identity: Schema.NonEmptyString,
  }),
]);
export type WorkbenchFolderCommand = typeof WorkbenchFolderCommand.Type;
export const WorkbenchFolderResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("preview"),
    identity: Schema.NonEmptyString,
    workspaceRoot: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("registered"),
    projectId: ProjectId,
    workspaceRoot: Schema.NonEmptyString,
    created: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literals(["invalid", "denied", "conflict", "failed", "created_unregistered"]),
  }),
]);
export type WorkbenchFolderResult = typeof WorkbenchFolderResult.Type;
