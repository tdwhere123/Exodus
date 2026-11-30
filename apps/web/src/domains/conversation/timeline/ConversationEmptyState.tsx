import { T, Var } from "gt-react";
import type { ReactNode } from "react";

export interface ConversationEmptyStateProps {
  readonly botName: string;
  readonly portrait?: ReactNode | undefined;
}

/** First-meeting stage for an empty Main conversation: an optional portrait slot above a short greeting. */
export function ConversationEmptyState({ botName, portrait }: ConversationEmptyStateProps) {
  const initial = botName.trim().charAt(0).toUpperCase() || "?";
  return (
    <section data-slot="conversation-empty">
      {portrait ?? (
        <div data-slot="conversation-empty-monogram" aria-hidden="true">
          {initial}
        </div>
      )}
      <h2 data-slot="conversation-empty-title">
        <T>
          Hi, I'm <Var>{botName}</Var>.
        </T>
      </h2>
      <p data-slot="conversation-empty-subtitle">
        <T>What's on your mind? Everyday things, a book, or a project.</T>
      </p>
    </section>
  );
}
