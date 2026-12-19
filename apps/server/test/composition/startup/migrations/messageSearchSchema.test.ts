import { assert, it } from "@effect/vitest";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@exodus/shared/composerContextReferences";
import { serializeAssistantCitation } from "@exodus/shared/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ConversationMessage } from "@exodus/contracts/execution";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  normalizeMessageSearchText,
  rebuildMessageSearch,
} from "../../../../src/execution/kernel/messageSearchIndex.ts";
import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import { upsertMessageRow } from "../../../../src/execution/kernel/executionRecords.ts";

const mainThread = Effect.succeed(false);

const message = (
  text: string,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage => ({
  id: MessageId.make("message:search"),
  threadId: ThreadId.make("thread:search"),
  runId: null,
  nodeId: null,
  role: "user",
  text,
  createdBy: "user",
  creationSource: "web",
  attachments: [],
  streaming: false,
  createdAt: DateTime.makeUnsafe("2026-09-01T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-09-01T00:00:00.000Z"),
  ...overrides,
});

it.effect(
  "message writes keep FTS edits, streaming, withdrawal and transaction rollback atomic",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const matches = (token: string) => sql`
      SELECT rowid FROM exodus_message_search WHERE exodus_message_search MATCH ${token}
    `;
      yield* upsertMessageRow(sql, message("lighthouse"), mainThread);
      assert.lengthOf(yield* matches("lighthouse"), 1);
      yield* upsertMessageRow(sql, message("harbour"), mainThread);
      // Replay the same message write: one canonical row and one posting remain.
      yield* upsertMessageRow(sql, message("harbour"), mainThread);
      assert.lengthOf(yield* matches("lighthouse"), 0);
      assert.lengthOf(yield* matches("harbour"), 1);

      for (const excluded of [
        message("harbour", { streaming: true }),
        message("harbour", { role: "system" }),
        message("harbour", { createdBy: "agent" }),
        message(ATTACHMENT_ONLY_BOOTSTRAP_PROMPT),
      ]) {
        yield* upsertMessageRow(sql, excluded, mainThread);
        assert.lengthOf(yield* sql`SELECT rowid FROM exodus_message_search`, 0);
        yield* rebuildMessageSearch(sql);
        assert.lengthOf(yield* sql`SELECT rowid FROM exodus_message_search`, 0);
        yield* upsertMessageRow(sql, message("harbour"), mainThread);
      }

      const failure = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* upsertMessageRow(sql, message("discarded"), mainThread);
            yield* rebuildMessageSearch(sql);
            return yield* Effect.fail("abort message transaction");
          }),
        )
        .pipe(Effect.flip);
      assert.strictEqual(failure, "abort message transaction");
      assert.lengthOf(yield* matches("discarded"), 0);
      assert.lengthOf(yield* matches("harbour"), 1);

      // A rowid rewrite and a physical withdrawal must update postings, too.
      yield* sql`UPDATE exodus_messages SET rowid = rowid + 100 WHERE message_id = 'message:search'`;
      const [indexed] = yield* matches("harbour");
      const [stored] =
        yield* sql`SELECT rowid FROM exodus_messages WHERE message_id = 'message:search'`;
      assert.deepEqual(indexed, stored);
      yield* sql`DELETE FROM exodus_messages WHERE message_id = 'message:search'`;
      assert.lengthOf(yield* matches("harbour"), 0);
      yield* rebuildMessageSearch(sql);
      assert.lengthOf(yield* sql`SELECT rowid FROM exodus_message_search`, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "rebuild preserves normalized citations, file labels and apostrophes without raw-text fallback",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const quotedText = "kittiwake’s résumé 灯台の光";
      const citation = serializeAssistantCitation({
        version: 1,
        environmentId: EnvironmentId.make("environment:local"),
        threadId: ThreadId.make("thread:source"),
        messageId: MessageId.make("message:source"),
        text: quotedText,
        comment: "question",
        start: 0,
        end: quotedText.length,
        prefix: "hiddenprefix",
        suffix: "hiddensuffix",
      });
      yield* upsertMessageRow(
        sql,
        message(`${citation} [\\_\\_init\\_\\_.py](file.py)`),
        mainThread,
      );
      // A row with no canonical search text is excluded in both incremental and rebuilt indexes.
      yield* sql`
      INSERT INTO exodus_messages
        (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('excluded', 'thread:search', 'user', 0, '', '', '{"text":"hiddenfallback"}')
    `;
      const assertPostings = Effect.gen(function* () {
        for (const token of ['"kittiwake\'s"', '"résumé"', '"灯台の光"', '"__init__.py"']) {
          assert.lengthOf(
            yield* sql`SELECT rowid FROM exodus_message_search WHERE exodus_message_search MATCH ${token}`,
            1,
            token,
          );
        }
        for (const token of ["hiddenprefix", "hiddensuffix", "hiddenfallback"]) {
          assert.lengthOf(
            yield* sql`SELECT rowid FROM exodus_message_search WHERE exodus_message_search MATCH ${token}`,
            0,
            token,
          );
        }
      });
      yield* assertPostings;
      yield* sql`INSERT INTO exodus_message_search (exodus_message_search) VALUES ('delete-all')`;
      yield* rebuildMessageSearch(sql);
      yield* assertPostings;
      assert.lengthOf(
        yield* sql`SELECT name FROM sqlite_schema WHERE name GLOB 'orchestration_v2_message_search*'`,
        0,
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect.each(["inserted", "updated", "rebuilt"])(
  "keeps normal messages indexed and excludes %s placeholders",
  (path) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const placeholders = [
        ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        ...[
          "",
          " ",
          "\n",
          "\t\r\n",
          "\v\f",
          "\u00a0",
          "\u1680",
          "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a",
          "\u2028\u2029\u202f\u205f\u3000\ufeff",
        ].map((whitespace) => `uLtRaThInK:${whitespace}${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`),
      ];
      const normal = [
        "normal context",
        ATTACHMENT_ONLY_BOOTSTRAP_PROMPT.toLowerCase(),
        `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT.toLowerCase()}`,
        `quoted ${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`,
        `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT} extra`,
        ` ${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`,
        `Ultrathink:\u0085${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`,
      ];
      for (const [index, text] of [...normal, ...placeholders].entries()) {
        const payload = JSON.stringify({ text, createdBy: "user" });
        const normalized = normalizeMessageSearchText(
          { role: "user", text, streaming: false, createdBy: "user" },
          { isSubagentThread: false },
        );
        const searchText = normalized;
        yield* sql`
          INSERT INTO exodus_messages
            (message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text)
          VALUES (${String(index)}, 'thread-1', 'user', 0,
            '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z',
            ${path === "updated" ? JSON.stringify({ text: "normal context" }) : payload},
            ${path === "updated" ? "normal context" : searchText})
        `;
        if (path === "updated") {
          yield* sql`
            UPDATE exodus_messages
            SET payload_json = ${payload}, search_text = ${searchText}
            WHERE message_id = ${String(index)}
          `;
        }
      }
      if (path === "rebuilt") {
        yield* sql`INSERT INTO exodus_message_search (exodus_message_search) VALUES ('delete-all')`;
        yield* rebuildMessageSearch(sql);
      }
      const indexed = yield* sql<{ readonly messageId: string }>`
        SELECT messages.message_id AS "messageId"
        FROM exodus_message_search AS search
        INNER JOIN exodus_messages AS messages ON messages.rowid = search.rowid
        ORDER BY messages.rowid
      `;
      assert.deepEqual(
        indexed.map((row) => row.messageId),
        normal.map((_, index) => String(index)),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
