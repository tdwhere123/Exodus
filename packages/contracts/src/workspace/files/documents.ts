import * as Schema from "effect/Schema";
import { DocumentTransferResult } from "../../content/portableDocument.ts";
import { SourceLocator, SourceRevisionRef } from "../../source/catalog/sources.ts";
import { strictCommandStruct } from "../../protocol/command/primitives.ts";
import { ProjectId, RunId } from "../../protocol/identity/baseSchemas.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import { FileContentRevision } from "./collaboration.ts";

const documentId = Schema.NonEmptyString;
const { digest, mtimeNs } = FileContentRevision.fields;
const line = Schema.Int.check(Schema.isGreaterThan(0));
const change = strictCommandStruct({
  line,
  text: Schema.String.check(Schema.isPattern(/^[^\r\n]*$/u)),
});
const revisionChange = {
  documentId,
  expectedDigest: digest,
  expectedMtimeNs: mtimeNs,
  protectedLines: Schema.Array(line),
  mode: Schema.Union([
    strictCommandStruct({ kind: Schema.Literal("preview"), draft: Schema.String }),
    strictCommandStruct({
      kind: Schema.Literal("commit"),
      editor: Schema.Literals(["clean", "dirty", "taken_over"]),
    }),
  ]),
};

export const WorkbenchDocument = Schema.Struct({
  documentId,
  ownerBotId: BotId,
  title: Schema.NonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  updatedAt: Schema.String,
  recoveryRequired: Schema.optionalKey(Schema.Literal(true)),
  folder: Schema.optionalKey(Schema.NonEmptyString),
  byteSize: Schema.optionalKey(Schema.NullOr(FileContentRevision.fields.byteSize)),
  missingFile: Schema.optionalKey(Schema.Literal(true)),
  trashToken: Schema.optionalKey(Schema.NonEmptyString),
  pendingMove: Schema.optionalKey(Schema.Literals(["trash", "restore", "purge"])),
  sharedWith: Schema.Array(BotId),
});
export type WorkbenchDocument = typeof WorkbenchDocument.Type;

// A Bot filter narrows the human's view. It never establishes the caller's identity.
export const WorkbenchDocumentCommand = Schema.Union([
  strictCommandStruct({ action: Schema.Literal("trash"), documentId }),
  strictCommandStruct({ action: Schema.Literal("resumeMove"), documentId }),
  strictCommandStruct({
    action: Schema.Literal("forgetMissing"),
    documentId,
    title: Schema.NonEmptyString,
    trashToken: Schema.NullOr(Schema.NonEmptyString),
    confirmed: Schema.Literal(true),
  }),
  strictCommandStruct({
    action: Schema.Literal("restore"),
    documentId,
    trashToken: Schema.NonEmptyString,
    name: Schema.optionalKey(Schema.NonEmptyString),
  }),
  strictCommandStruct({
    action: Schema.Literal("purge"),
    documentId,
    trashToken: Schema.NonEmptyString,
    confirmed: Schema.Literal(true),
  }),
  strictCommandStruct({ action: Schema.Literal("applyReply"), ...revisionChange, runId: RunId }),
  strictCommandStruct({
    action: Schema.Literal("locate"),
    documentId,
    revision: FileContentRevision,
    from: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    to: line,
  }),
  strictCommandStruct({
    action: Schema.Literal("revise"),
    ...revisionChange,
    baseDigest: digest,
    changes: Schema.NonEmptyArray(change),
  }),
  strictCommandStruct({
    action: Schema.Literal("undo"),
    ...revisionChange,
    beforeDigest: digest,
    afterDigest: digest,
    line: Schema.optionalKey(line),
  }),
  strictCommandStruct({ action: Schema.Literal("delivery"), source: SourceRevisionRef }),
  strictCommandStruct({
    action: Schema.Literal("exportDocument"),
    documentId,
    digest,
    mtimeNs,
    format: Schema.Literals([
      "package",
      "html",
      "pdf",
      "docx",
      "text",
      "markdown",
      "json",
      "csv",
      "xlsx",
    ]),
    acceptedLosses: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  strictCommandStruct({ action: Schema.Literal("link"), documentId, source: SourceRevisionRef }),
  strictCommandStruct({ action: Schema.Literal("history"), documentId }),
  strictCommandStruct({ action: Schema.Literal("version"), documentId, digest }),
  strictCommandStruct({
    action: Schema.Literal("list"),
    includeTrash: Schema.optionalKey(Schema.Boolean),
    botId: Schema.optionalKey(BotId),
  }),
  strictCommandStruct({
    action: Schema.Literals(["read", "reveal"]),
    documentId,
    botId: Schema.optionalKey(BotId),
  }),
  strictCommandStruct({
    action: Schema.Literal("create"),
    botId: BotId,
    name: Schema.NonEmptyString,
    source: Schema.optionalKey(SourceRevisionRef),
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
  Schema.Struct({ kind: Schema.Literal("transfer"), result: DocumentTransferResult }),
  Schema.Struct({ kind: Schema.Literal("losses"), losses: Schema.Array(Schema.String) }),
  Schema.Struct({
    kind: Schema.Literal("location"),
    documentId,
    revision: FileContentRevision,
    startLine: line,
    endLine: line,
  }),
  Schema.Struct({
    kind: Schema.Literal("preview"),
    contents: Schema.String,
    conflicts: Schema.Array(line),
  }),
  Schema.Struct({
    kind: Schema.Literal("revised"),
    beforeDigest: digest,
    digest,
    mtimeNs,
    conflicts: Schema.Array(line),
  }),
  Schema.Struct({ kind: Schema.Literal("paused") }),
  Schema.Struct({
    kind: Schema.Literal("delivery"),
    ownerBotId: Schema.optionalKey(BotId),
    reply: Schema.optionalKey(Schema.Struct({ documentId, runId: RunId })),
    source: SourceRevisionRef,
    locator: SourceLocator,
    digest,
    contents: Schema.String,
    documentId: Schema.NullOr(documentId),
  }),
  Schema.Struct({
    kind: Schema.Literal("history"),
    edits: Schema.Array(Schema.Struct({ runId: RunId, beforeDigest: digest, afterDigest: digest })),
    origins: Schema.Array(Schema.Struct({ ...SourceRevisionRef.fields, digest })),
    versions: Schema.Array(Schema.Struct({ digest, capturedAt: Schema.String })),
  }),
  Schema.Struct({ kind: Schema.Literal("version"), digest, contents: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("list"), documents: Schema.Array(WorkbenchDocument) }),
  Schema.Struct({
    kind: Schema.Literals(["saved", "read"]),
    document: WorkbenchDocument,
    digest,
    mtimeNs,
    contents: Schema.optionalKey(Schema.String),
    byteSize: Schema.optionalKey(FileContentRevision.fields.byteSize),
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
    kind: Schema.Literals(["invalid", "denied", "conflict", "failed", "registration_unknown"]),
  }),
]);
export type WorkbenchFolderResult = typeof WorkbenchFolderResult.Type;
