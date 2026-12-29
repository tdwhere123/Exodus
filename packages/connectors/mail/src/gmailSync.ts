import * as Effect from "effect/Effect";

import { historyId, parseGmailList, parseGmailMessage } from "./gmail.ts";
import { takeGmailHistory, type GmailProgress } from "./gmailProgress.ts";
import type { MailSubscriptionConfig } from "./definition.ts";

export type GmailOperation =
  | { readonly kind: "profile" }
  | { readonly kind: "list"; readonly limit: number; readonly label?: string }
  | { readonly kind: "history"; readonly start: string; readonly page: string | null }
  | { readonly kind: "message"; readonly id: string }
  | { readonly kind: "message_metadata"; readonly id: string };
export type GmailFailure =
  | { readonly _tag: "auth_failed" }
  | { readonly _tag: "rate_limited"; readonly retryAfterMs?: number }
  | { readonly _tag: "response_too_large" }
  | { readonly _tag: "transient_unavailable" };
export type GmailExchange = (
  config: MailSubscriptionConfig,
  credentialScopeKey: string,
  operation: GmailOperation,
) => Effect.Effect<
  { readonly status: 200; readonly body: unknown } | { readonly status: 404 },
  GmailFailure
>;
export type GmailMessage = NonNullable<ReturnType<typeof parseGmailMessage>> & {
  readonly contentCoverage: "bounded_preview" | "metadata_only";
};
type MailChange =
  | { readonly id: string; readonly kind: "matched"; readonly message: GmailMessage }
  | { readonly id: string; readonly kind: "removed" | "outside_filter" };
const transient = { _tag: "transient_unavailable" } as const;

function matches(message: GmailMessage, config: MailSubscriptionConfig): boolean {
  if (config.label !== undefined && !message.labels.includes(config.label)) return false;
  if (config.sender === undefined) return true;
  const mailbox = /<([^<>]+)>$/.exec(message.sender)?.[1] ?? message.sender;
  return mailbox.toLowerCase() === config.sender.toLowerCase();
}

/**
 * Side-effect-free apart from the read-only exchange. Callers must commit the
 * returned page, membership updates and progress together; a failed read
 * leaves the caller's cursor unchanged. Neither operation nor response
 * carries a credential or the name of an attachment to fetch.
 */
export function makeGmailSync(exchange: GmailExchange) {
  return Effect.fn("GmailSync.read")(function* (
    config: MailSubscriptionConfig,
    credentialScopeKey: string,
    previous: GmailProgress | null,
    maxChanges: number,
    startOfflineAfter?: number,
  ) {
    const read = (op: GmailOperation) => exchange(config, credentialScopeKey, op);
    const getMessage = Effect.fn("GmailSync.message")(function* (id: string) {
      const result = yield* read({ kind: "message", id }).pipe(
        Effect.map((response) => ({ response, contentCoverage: "bounded_preview" as const })),
        Effect.catchTags({
          response_too_large: () =>
            read({ kind: "message_metadata", id }).pipe(
              Effect.map((response) => ({ response, contentCoverage: "metadata_only" as const })),
            ),
        }),
      );
      if (result.response.status === 404) return { id, kind: "removed" as const };
      const parsed = parseGmailMessage(result.response.body);
      if (!parsed || parsed.messageId !== id) return yield* Effect.fail(transient);
      // Metadata fallback never publishes text or attachment data, even if the provider returned it.
      const message: GmailMessage = {
        ...parsed,
        ...(result.contentCoverage === "metadata_only" ? { text: "", attachments: [] } : {}),
        contentCoverage: result.contentCoverage,
      };
      return matches(message, config)
        ? { id, kind: "matched" as const, message }
        : { id, kind: "outside_filter" as const };
    });
    if (!Number.isInteger(maxChanges) || maxChanges < 1 || maxChanges > 64) {
      return yield* Effect.fail(transient);
    }
    if (previous !== null) {
      const res = yield* read({ kind: "history", start: previous.start, page: previous.page });
      if (res.status === 200) {
        const page = takeGmailHistory(previous, res.body, maxChanges, startOfflineAfter);
        if (!page) return yield* Effect.fail(transient);
        const changes = yield* Effect.forEach(page.changes, (change) => {
          const effect: Effect.Effect<MailChange, GmailFailure> =
            change.kind === "deleted"
              ? Effect.succeed({ id: change.id, kind: "removed" })
              : getMessage(change.id);
          return Effect.map(effect, (fact) => ({
            ...fact,
            historyId: change.historyId,
            added: change.kind === "added",
          }));
        });
        return { mode: "incremental" as const, changes, next: page.next, caughtUp: page.caughtUp };
      }
    }

    // Capture the history anchor before listing so a concurrent delivery
    // after the anchor is picked up by the next history read.
    const profile = yield* read({ kind: "profile" });
    const start =
      profile.status === 200 && profile.body !== null && typeof profile.body === "object"
        ? historyId((profile.body as { historyId?: unknown }).historyId)
        : undefined;
    if (!start || (previous !== null && BigInt(start) < BigInt(previous.start))) {
      return yield* Effect.fail(transient);
    }
    const limit = Math.min(maxChanges, 16);
    const list = yield* read({
      kind: "list",
      limit,
      ...(config.label === undefined ? {} : { label: config.label }),
    });
    const page = list.status === 200 ? parseGmailList(list.body) : undefined;
    if (!page || page.ids.length > limit) return yield* Effect.fail(transient);
    const changes = yield* Effect.forEach(page.ids, getMessage);
    return {
      mode: "snapshot" as const,
      changes,
      next: { start, page: null, partial: null } satisfies GmailProgress,
      historyGap: previous === null ? null : ("gmail_history_expired" as const),
      // A bounded latest snapshot never claims full historical coverage.
      snapshotTruncated: page.next !== null,
    };
  });
}
