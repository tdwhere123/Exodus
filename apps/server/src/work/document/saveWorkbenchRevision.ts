// @effect-diagnostics nodeBuiltinImport:off -- compare the actual revision written by the Host.
import * as NodeCrypto from "node:crypto";
import type { RunId } from "@exodus/contracts/protocol/identity";
import type {
  WorkbenchDocument,
  WorkbenchDocumentCommand,
  WorkbenchDocumentResult,
} from "@exodus/contracts/workspace";
import { AuthFilesystemWriteScope } from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { WorkspaceFileSystem } from "../../workspace/files/fs/WorkspaceFileSystem.ts";
import { planReplyEdit } from "./documentReply.ts";
import { planDocumentRevision } from "./documentRevision.ts";
import {
  type Receipt,
  audience,
  capture,
  documentRows,
  existing,
  location,
  validWorkbenchContents,
} from "./workbenchDocumentCatalog.ts";

type RevisionRequest = Extract<WorkbenchDocumentCommand, { expectedDigest: string }>;
type RevisionIntent = {
  id: string;
  beforeDigest: string;
  afterDigest: string;
  replyRunId: RunId | null;
  conflicts: string | null;
  completedMtimeNs: string | null;
};
const conflict = { kind: "conflict" } as const;
const encodeConflictLines = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.Int)));
const hashText = (contents: string) =>
  NodeCrypto.createHash("sha256").update(contents).digest("hex");

const readIntent = Effect.fn("Workbench.readIntent")(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  const [intent] = yield* sql<RevisionIntent>`
    SELECT intent_id AS id,before_digest AS beforeDigest,after_digest AS afterDigest,
      reply_run_id AS replyRunId,conflicts_json AS conflicts,completed_mtime_ns AS completedMtimeNs
    FROM exodus_workbench_revision_intents WHERE document_id=${id}`;
  return intent ?? null;
});

const revisionResult = (
  document: WorkbenchDocument,
  intent: RevisionIntent,
  mtimeNs: string,
): WorkbenchDocumentResult => {
  const { recoveryRequired: _, ...ready } = document;
  return intent.conflicts === null
    ? { kind: "saved", document: ready, digest: intent.afterDigest, mtimeNs }
    : {
        kind: "revised",
        beforeDigest: intent.beforeDigest,
        digest: intent.afterDigest,
        mtimeNs,
        conflicts: JSON.parse(intent.conflicts) as number[],
      };
};

const finishRevision = Effect.fn("Workbench.finishRevision")(function* (
  document: WorkbenchDocument,
  intent: RevisionIntent,
  contents: string,
  mtimeNs: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { documentId } = document;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* capture(documentId, intent.afterDigest, contents, now);
  if (intent.replyRunId)
    yield* sql`INSERT INTO exodus_document_reply_edits(run_id,document_id,before_digest,after_digest)
      VALUES(${intent.replyRunId},${documentId},${intent.beforeDigest},${intent.afterDigest})`;
  yield* sql`UPDATE exodus_workbench_revision_intents SET completed_mtime_ns=${mtimeNs}
    WHERE document_id=${documentId} AND intent_id=${intent.id}`;
  yield* sql`UPDATE exodus_workbench_documents SET pending_digest=NULL,updated_at=${now}
    WHERE document_id=${documentId}`;
  const { recoveryRequired: _, ...ready } = document;
  const updated = { ...ready, updatedAt: now };
  return { document: updated, result: revisionResult(updated, intent, mtimeNs) };
});

export const readWorkbenchRevision = Effect.fn("Workbench.readRevision")(function* (
  target: ReturnType<typeof location>,
) {
  const files = yield* WorkspaceFileSystem;
  const current = yield* files.readFile(target);
  if (
    current.truncated ||
    current.contents === undefined ||
    current.digest !== hashText(current.contents) ||
    !current.mtimeNs
  )
    return null;
  return { contents: current.contents, digest: current.digest, mtimeNs: current.mtimeNs };
});

const planRevision = Effect.fn("Workbench.planRevision")(function* (
  input: RevisionRequest,
  row: Receipt,
  before: string,
  principal?: VerifiedHumanPrincipal,
) {
  if (input.action === "edit")
    return { kind: "preview", contents: input.contents, conflicts: null } as const;
  if (input.mode.kind === "commit" && input.mode.editor !== "clean")
    return { kind: "paused" } as const;
  const plan = yield* input.action === "applyReply"
    ? planReplyEdit(input, row.ownerBotId, before, principal, row.pendingDigest)
    : planDocumentRevision(input, before);
  if (plan.kind !== "preview") return plan;
  if (!validWorkbenchContents(plan.contents)) return { kind: "invalid" } as const;
  if (input.mode.kind === "commit" && plan.contents === before) return conflict;
  return plan;
});

// Use the asserted file revision and command to make an exact retry replay-safe. No
// separate client state or mutable request ID is needed to recover a lost response.
const revisionId = (input: RevisionRequest) =>
  hashText(
    JSON.stringify([
      input.action,
      input.documentId,
      input.expectedDigest,
      input.expectedMtimeNs,
      input.action === "edit" ? hashText(input.contents) : input.protectedLines,
      input.action === "applyReply" ? input.runId : null,
      input.action === "revise"
        ? [input.baseDigest, input.changes.map(({ line, text }) => [line, text])]
        : null,
      input.action === "undo" ? [input.beforeDigest, input.afterDigest, input.line ?? null] : null,
    ]),
  );

const targetForRevision = Effect.fn("Workbench.revisionTarget")(function* (documentId: string) {
  const { baseDir } = yield* ServerConfig;
  const [row] = yield* documentRows(documentId);
  if (!row || row.trashToken) return { kind: "missing" } as const;
  if (row.pendingMove) return conflict;
  const document = yield* audience(row);
  if (!document) return { kind: "denied" } as const;
  const target = location(baseDir, row);
  if (!(yield* existing(target))) return { kind: "missing" } as const;
  const current = yield* readWorkbenchRevision(target);
  return current ? ({ kind: "target", row, document, target, current } as const) : conflict;
});

const stageRevision = Effect.fn("Workbench.stageRevision")(function* (
  input: RevisionRequest,
  id: string,
  preview: boolean,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const loaded = yield* targetForRevision(input.documentId);
      if (loaded.kind !== "target") return loaded;
      const { row, document, current } = loaded;
      const prior = yield* readIntent(row.documentId);
      if (!preview && prior?.id === id && current.digest === prior.afterDigest) {
        if (prior.completedMtimeNs !== null)
          return current.mtimeNs === prior.completedMtimeNs
            ? revisionResult(document, prior, current.mtimeNs)
            : conflict;
        return (yield* finishRevision(document, prior, current.contents, current.mtimeNs)).result;
      }
      // An unfinished creation or an unexplained third digest needs human review.
      // Do not replace it or clear the marker after a mismatched retry.
      if (row.pendingDigest && (!prior || current.digest !== prior.beforeDigest)) return conflict;
      if (current.digest !== input.expectedDigest || current.mtimeNs !== input.expectedMtimeNs)
        return conflict;
      const plan = yield* planRevision(input, row, current.contents, principal);
      if (plan.kind !== "preview") return plan;
      if (preview) return { ...plan, conflicts: plan.conflicts ?? [] };
      const after = hashText(plan.contents);
      if (after === current.digest) {
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* capture(row.documentId, current.digest, current.contents, now);
        if (row.pendingDigest) {
          yield* sql`DELETE FROM exodus_workbench_revision_intents WHERE document_id=${row.documentId}`;
          yield* sql`UPDATE exodus_workbench_documents SET pending_digest=NULL WHERE document_id=${row.documentId}`;
        }
        return revisionResult(
          document,
          {
            id,
            beforeDigest: current.digest,
            afterDigest: after,
            replyRunId: null,
            conflicts: null,
            completedMtimeNs: current.mtimeNs,
          },
          current.mtimeNs,
        );
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* capture(row.documentId, current.digest, current.contents, now);
      const replyRunId = input.action === "applyReply" ? input.runId : null;
      const conflicts = plan.conflicts === null ? null : yield* encodeConflictLines(plan.conflicts);
      yield* sql`INSERT INTO exodus_workbench_revision_intents
        (document_id,intent_id,before_digest,after_digest,reply_run_id,conflicts_json)
        VALUES(${row.documentId},${id},${current.digest},${after},${replyRunId},${conflicts})
        ON CONFLICT(document_id) DO UPDATE SET intent_id=excluded.intent_id,
          before_digest=excluded.before_digest,after_digest=excluded.after_digest,
          reply_run_id=excluded.reply_run_id,conflicts_json=excluded.conflicts_json,
          completed_mtime_ns=NULL`;
      yield* sql`UPDATE exodus_workbench_documents SET pending_digest=${after}
        WHERE document_id=${row.documentId}`;
      return { kind: "prepared" } as const;
    }),
  );
});

export const saveRevision = Effect.fn("Workbench.saveRevision")(function* (
  input: RevisionRequest,
  principal?: VerifiedHumanPrincipal,
) {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* WorkspaceFileSystem;
  const id = revisionId(input);
  const preview = input.action !== "edit" && input.mode.kind === "preview";
  if (input.action !== "edit" && input.mode.kind === "commit" && input.mode.editor !== "clean")
    return { kind: "paused" } as const;
  if (input.action === "edit" && !validWorkbenchContents(input.contents))
    return { kind: "invalid" } as const;
  if (
    input.action === "applyReply" &&
    (!isVerifiedHumanOperatePrincipal(principal) ||
      !principal.scopes.includes(AuthFilesystemWriteScope))
  )
    return { kind: "denied" } as const;

  const prepared = yield* stageRevision(input, id, preview, principal);
  if (prepared.kind !== "prepared") return prepared;

  // The intent survives host termination or a failed receipt transaction. Do not
  // start a second write without checking the same operation, file and permissions.
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const loaded = yield* targetForRevision(input.documentId);
      if (loaded.kind !== "target") return loaded;
      const { row, document, target, current } = loaded;
      const intent = yield* readIntent(row.documentId);
      if (!intent || intent.id !== id) return conflict;
      if (current.digest === intent.afterDigest) {
        if (intent.completedMtimeNs)
          return current.mtimeNs === intent.completedMtimeNs
            ? revisionResult(document, intent, current.mtimeNs)
            : conflict;
        return (yield* finishRevision(document, intent, current.contents, current.mtimeNs)).result;
      }
      if (
        intent.completedMtimeNs !== null ||
        row.pendingDigest !== intent.afterDigest ||
        current.digest !== intent.beforeDigest ||
        current.mtimeNs !== input.expectedMtimeNs
      )
        return conflict;
      const plan = yield* planRevision(input, row, current.contents, principal);
      if (plan.kind !== "preview") return plan;
      if (hashText(plan.contents) !== intent.afterDigest) return conflict;
      const { digest, mtimeNs } = yield* files.writeFile(
        {
          ...target,
          contents: plan.contents,
          expectedDigest: current.digest,
          expectedMtimeNs: current.mtimeNs,
        },
        row.projectId ? undefined : row.ownerBotId,
      );
      if (digest !== intent.afterDigest || !mtimeNs)
        return yield* Effect.fail({ _tag: "UnknownRevision" as const });
      return (yield* finishRevision(document, intent, plan.contents, mtimeNs)).result;
    }),
  );
});

// An ordinary human read can finish bookkeeping, but never writes a file or
// guesses what happened to a mismatching / partial revision.
export const recoverRecordedRevision = Effect.fn("Workbench.recoverRecordedRevision")(function* (
  row: Receipt,
  document: WorkbenchDocument,
  target: ReturnType<typeof location>,
  snapshot?: { contents: string; digest: string; mtimeNs: string },
) {
  if (!row.pendingDigest || row.pendingMove) return document;
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const intent = yield* readIntent(row.documentId);
        if (!intent || intent.completedMtimeNs !== null || intent.afterDigest !== row.pendingDigest)
          return document;
        // Settle the same verified bytes returned by read. Only list lacks a snapshot.
        const current = snapshot ?? (yield* readWorkbenchRevision(target));
        if (!current || current.digest !== intent.afterDigest) return document;
        const settled = yield* finishRevision(document, intent, current.contents, current.mtimeNs);
        return settled.document;
      }),
    )
    .pipe(Effect.orElseSucceed(() => document));
});
