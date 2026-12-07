import { T } from "gt-react";

import type { ContactsRailProps } from "./contactsTypes";

type ChatHit = NonNullable<ContactsRailProps["chatHits"]>[number];
type ChatSearchStatus = NonNullable<ContactsRailProps["chatSearchStatus"]>;

export function ContactChatHits({
  hasQuery,
  hits,
  status,
  onSelect,
}: {
  readonly hasQuery: boolean;
  readonly hits: readonly ChatHit[];
  readonly status: ChatSearchStatus;
  readonly onSelect: ((id: string) => void) | undefined;
}) {
  return (
    <>
      {status === "pending" ? (
        <p data-relation="contact-empty" data-chat-search-status="pending" role="status">
          <T>Searching conversations</T>
        </p>
      ) : null}
      {status === "error" ? (
        <p data-relation="contact-empty" data-chat-search-status="error" role="alert">
          <T>Search failed</T>
        </p>
      ) : null}
      {status === "limited" ? (
        <p data-relation="contact-empty" data-chat-search-status="limited" role="status">
          <T>Showing only some chat matches. Try a more specific search.</T>
        </p>
      ) : null}
      {hasQuery && hits.length > 0 ? (
        <div data-relation="contact-chat-hits" data-chat-search-status={status}>
          {hits.map((hit) => (
            <button
              key={hit.id}
              type="button"
              data-relation="contact-row"
              data-chat-hit=""
              data-chat-scope={hit.scope}
              onClick={() => onSelect?.(hit.id)}
            >
              <span data-relation="contact-copy">
                <span data-relation="contact-name">{hit.title}</span>
                <span data-relation="contact-preview">{hit.snippet}</span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
