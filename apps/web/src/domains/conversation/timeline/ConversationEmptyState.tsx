import { T, Var } from "gt-react";
import type { ReactNode } from "react";

import { GitFork, UsersThree } from "~/ui/icons";

export interface ConversationEmptyStateProps {
  readonly kind?: "main" | "room" | "fork" | undefined;
  readonly botName: string;
  readonly portrait?: ReactNode | undefined;
  readonly subtitle?: ReactNode | undefined;
}

/** First-meeting stage for an empty Main, Room, or Fork conversation. */
export function ConversationEmptyState({
  kind = "main",
  botName,
  portrait,
  subtitle,
}: ConversationEmptyStateProps) {
  const initial = botName.trim().charAt(0).toUpperCase() || "?";

  if (kind === "room") {
    return (
      <section data-slot="conversation-empty" data-empty-kind="room" aria-label={botName}>
        {portrait ?? (
          <div data-slot="conversation-empty-monogram" aria-hidden="true">
            <UsersThree size={28} weight="light" />
          </div>
        )}
        <p data-slot="conversation-empty-subtitle">
          {subtitle ?? <T>Use @ to choose who replies.</T>}
        </p>
      </section>
    );
  }

  if (kind === "fork") {
    return (
      <section data-slot="conversation-empty" data-empty-kind="fork" aria-label={botName}>
        {portrait ?? (
          <div data-slot="conversation-empty-monogram" aria-hidden="true">
            <GitFork size={26} weight="light" />
          </div>
        )}
        <p data-slot="conversation-empty-subtitle">
          {subtitle ?? (
            <T>Explore this branch freely, and bring back a conclusion whenever you're ready.</T>
          )}
        </p>
      </section>
    );
  }

  return (
    <section data-slot="conversation-empty" data-empty-kind="main">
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
        {subtitle ?? <T>What's on your mind? Everyday things, a book, or a project.</T>}
      </p>
    </section>
  );
}
