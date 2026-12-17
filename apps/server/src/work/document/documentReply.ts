import { AuthFilesystemWriteScope } from "@exodus/contracts/access";
import type { BotId, MessageId } from "@exodus/contracts/protocol/identity";
import type { WorkbenchDocumentCommand } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { personalDocumentTitle } from "../../access/disclosure/personalDocument.ts";
import { authorizeHumanSourceRead } from "../../access/disclosure/SourceAuthorization.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import { mainReplySourceId } from "../../source/reader/mainMessageSources.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { readUnifiedBodyPage } from "../../source/reader/UnifiedSourceReader.ts";
import { planDocumentRevision } from "./documentRevision.ts";

const denied = { kind: "denied" } as const;
export const planReplyEdit = Effect.fn("Workbench.planReplyEdit")(function* (
  input: Extract<WorkbenchDocumentCommand, { action: "applyReply" }>,
  owner: BotId,
  current: string,
  principal?: VerifiedHumanPrincipal,
  expectedPendingDigest: string | null = null,
) {
  if (
    !isVerifiedHumanOperatePrincipal(principal) ||
    !principal.scopes.includes(AuthFilesystemWriteScope)
  )
    return denied;
  const { documentId, runId } = input;
  const snapshot = yield* readExecutionSnapshot({ runId });
  const pin = snapshot?.editorDisclosure;
  if (
    !snapshot ||
    !pin ||
    pin.botId !== owner ||
    !("documentId" in pin.target) ||
    !pin.target.replaceSelection ||
    pin.target.ownerBotId !== owner ||
    pin.target.documentId !== documentId ||
    !(yield* personalDocumentTitle(documentId, owner, expectedPendingDigest))
  )
    return denied;
  const sql = yield* SqlClient.SqlClient;
  const messages = yield* sql<{
    id: MessageId;
  }>`SELECT m.message_id AS id FROM orchestration_v2_projection_messages m
 JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id AND r.thread_id=m.thread_id
 JOIN exodus_execution_bindings b ON b.thread_id=r.thread_id AND b.binding_id=${snapshot.bindingId}
 WHERE b.generation=${snapshot.bindingGeneration} AND b.bot_id=${owner} AND b.kind='bot_main' AND b.status='valid'
 AND r.run_id=${runId} AND r.status='completed' AND r.thread_id=${snapshot.t3ThreadId}
 AND m.role='assistant' AND m.streaming=0 LIMIT 2`;
  if (messages.length !== 1) return denied;
  const source = yield* lookupFormalSource(mainReplySourceId(messages[0]!.id));
  if (
    !source ||
    source.author.kind !== "bot" ||
    source.author.botId !== owner ||
    source.publicationStatus !== "committed" ||
    source.deletedAt ||
    source.locator.kind !== "thread_message" ||
    source.locator.threadId !== snapshot.t3ThreadId ||
    (yield* authorizeHumanSourceRead(principal, source)).decision !== "allow"
  )
    return denied;
  const previous = yield* sql`SELECT 1 FROM exodus_document_reply_edits WHERE run_id=${runId}`;
  if (previous.length) return { kind: "conflict" } as const;
  const page = yield* readUnifiedBodyPage(source, { offset: 0, limit: 65536 });
  if (page.kind !== "page" || page.hasMore) return { kind: "invalid" } as const;
  const baseDigest = pin.target.revision.digest;
  const [base] = yield* sql<{
    contents: string;
  }>`SELECT contents FROM exodus_workbench_versions WHERE document_id=${documentId} AND digest=${baseDigest}`;
  if (!base) return { kind: "conflict" } as const;
  const text = base.contents.replace(/\r\n?/gu, "\n");
  const { from, to } = pin.target.selection;
  if (to > text.length) return { kind: "conflict" } as const;
  const start = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
  const end = text.indexOf("\n", to);
  const first = text.slice(0, start).split("\n").length;
  const lines = (
    text.slice(start, from) +
    page.text.replace(/\r\n?/gu, "\n") +
    text.slice(to, end === -1 ? text.length : end)
  ).split("\n");
  const replaced = text.slice(from, to).split("\n").length;
  if (lines.length !== replaced) {
    // A change in line count invalidates subsequent editor coordinates.
    const working = input.mode.kind === "preview" ? input.mode.draft : current;
    if (working !== base.contents || input.protectedLines.some((line) => line >= first))
      return { kind: "conflict" } as const;
    const parts = working.split(/(\r\n|\r|\n)/u);
    const index = (first - 1) * 2;
    parts.splice(index, replaced * 2 - 1, lines.join(parts[index + 1] ?? parts[1] ?? "\n"));
    return { kind: "preview", contents: parts.join(""), conflicts: [] } as const;
  }
  return yield* planDocumentRevision(
    {
      ...input,
      action: "revise",
      baseDigest,
      changes: [
        { line: first, text: lines[0]! },
        ...lines.slice(1).map((value, index) => ({ line: first + index + 1, text: value })),
      ],
    },
    current,
  );
});
