import { assistantCitationsToPlainText } from "@exodus/shared/assistantCitations";
import { isAttachmentOnlyBootstrapPrompt } from "@exodus/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

// A file mention stores `__init__.py` as `[\_\_init\_\_.py](...)`; the index
// holds the label as it reads, so search can find the name as typed.
const LINK_LABEL = /(!?\[)([^\]\n]*)(\]\([^)\s]*\))/g;

const toReadableText = (text: string) =>
  assistantCitationsToPlainText(text).replace(
    LINK_LABEL,
    (_link, open: string, label: string, close: string) =>
      open + label.replace(/\\([*_])/g, "$1") + close,
  );

/** Whether a non-streaming message should be entered into the FTS5 message search index. */
export const isSearchEligibleMessage = (message: {
  readonly role: string;
  readonly text: string;
  readonly streaming: boolean;
  readonly createdBy?: string | null;
}) =>
  !message.streaming &&
  (message.role === "assistant" ||
    (message.role === "user" && (message.createdBy ?? "user") === "user")) &&
  !isAttachmentOnlyBootstrapPrompt(message.text);

/**
 * Normalized searchable text written to `exodus_messages.search_text`,
 * or `null` when the message is excluded from FTS5 indexing so SQLite triggers never parse JSON.
 */
export const normalizeMessageSearchText = (
  message: {
    readonly role: string;
    readonly text: string;
    readonly streaming: boolean;
    readonly createdBy?: string | null;
  },
  options: { readonly isSubagentThread: boolean },
): string | null =>
  options.isSubagentThread || !isSearchEligibleMessage(message)
    ? null
    : toReadableText(message.text).replace(/[’‘]/g, "'");

/**
 * Refills the search index from the messages table. The index is keyed by
 * message rowid, so anything that may renumber or copy rows (VACUUM, a dev
 * database copy) rebuilds it instead of trusting it. On an SQLite build without
 * FTS5 trigrams, the index table is absent.
 */
export const rebuildMessageSearch = Effect.fn("MessageSearchIndex.rebuild")(function* (
  sql: SqlClient.SqlClient,
) {
  const index = yield* sql`
    SELECT 1 FROM sqlite_master WHERE name = 'exodus_message_search'
  `;
  if (index.length === 0) return;
  // One transaction: an interrupt between clear and refill would leave an
  // empty index that nothing repairs, since search only checks the table exists.
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        INSERT INTO exodus_message_search (exodus_message_search)
        VALUES ('delete-all')
      `;
      yield* sql`
        INSERT INTO exodus_message_search (rowid, text)
        SELECT messages.rowid, messages.search_text
        FROM exodus_messages AS messages
        WHERE messages.streaming = 0 AND messages.search_text IS NOT NULL
      `;
    }),
  );
});
