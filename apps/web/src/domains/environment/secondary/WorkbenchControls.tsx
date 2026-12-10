import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import {
  PULL_REQUEST_REACTION_ORDER,
  pullRequestReactionEmoji,
  pullRequestReactionName,
} from "@exodus/client-runtime/workspace/source-control";
import type { PullRequestReaction, PullRequestReactionContent } from "@exodus/contracts/workspace";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { formatEnvironmentQueryError } from "~/rpc/environmentQuery";
import { Button } from "~/ui/primitives/button";

export function useWorkbenchMutation(refresh: () => void) {
  const resolve = useMessages();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return {
    pending,
    error,
    async run(send: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>) {
      if (inFlight.current) return false;
      inFlight.current = true;
      setPending(true);
      setError(null);
      return withUiCleanup(
        async () => {
          try {
            const result = await send();
            if (result._tag === "Failure")
              setError(formatEnvironmentQueryError(result.cause, resolve));
            return AsyncResult.isSuccess(result);
          } catch (error) {
            setError(formatEnvironmentQueryError(Cause.die(error), resolve));
            return false;
          }
        },
        () => {
          // A lost response can follow a committed write. Re-read without resending the mutation.
          refresh();
          inFlight.current = false;
          setPending(false);
        },
      );
    },
  };
}

export function WorkbenchQueryFeedback({
  query,
}: {
  readonly query: {
    readonly error: string | null;
    readonly isPending: boolean;
    readonly refresh: () => void;
  };
}) {
  if (query.error !== null) {
    return (
      <div role="alert" data-slot="sc-action-error">
        <span>{query.error}</span>
        <Button size="xs" variant="ghost" onClick={query.refresh} disabled={query.isPending}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }
  return query.isPending ? (
    <p role="status">
      <T>Loading…</T>
    </p>
  ) : null;
}

export function WorkbenchMessageForm({
  label,
  initialBody = "",
  disabled,
  onSubmit,
  onCancel,
}: {
  readonly label: string;
  readonly initialBody?: string;
  readonly disabled: boolean;
  readonly onSubmit: (body: string) => Promise<boolean>;
  readonly onCancel?: () => void;
}) {
  const [body, setBody] = useState(initialBody);
  return (
    <form
      data-slot="issue-comment-composer"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!disabled && body.trim() && (await onSubmit(body))) setBody("");
      }}
    >
      <textarea
        data-slot="issue-composer-textarea"
        aria-label={label}
        value={body}
        rows={3}
        maxLength={65_536}
        onChange={(event) => setBody(event.currentTarget.value)}
        disabled={disabled}
      />
      <div data-slot="issue-create-actions">
        {onCancel && (
          <Button type="button" size="xs" variant="ghost" onClick={onCancel} disabled={disabled}>
            <T>Cancel</T>
          </Button>
        )}
        <Button type="submit" size="xs" disabled={disabled || !body.trim()}>
          {label}
        </Button>
      </div>
    </form>
  );
}

export function WorkbenchReactions({
  reactions = [],
  disabled,
  available = PULL_REQUEST_REACTION_ORDER,
  onToggle,
}: {
  readonly reactions?: ReadonlyArray<PullRequestReaction> | undefined;
  readonly disabled: boolean;
  readonly available?: ReadonlyArray<PullRequestReactionContent>;
  readonly onToggle?: ((content: PullRequestReactionContent, reacted: boolean) => void) | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={gt("Reactions")}>
      {available.map((content) => {
        const reaction = reactions.find((item) => item.content === content);
        if (reaction === undefined && onToggle === undefined) return null;
        const label = pullRequestReactionName(content, resolve);
        const pressed = reaction?.viewerHasReacted ?? false;
        return onToggle === undefined ? (
          <span key={content}>
            <span className="sr-only">{label}</span>
            <span aria-hidden="true">{pullRequestReactionEmoji(content)}</span> {reaction?.count}
          </span>
        ) : (
          <Button
            key={content}
            size="xs"
            variant="ghost"
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            onClick={() => onToggle(content, !pressed)}
          >
            {pullRequestReactionEmoji(content)} {reaction?.count}
          </Button>
        );
      })}
    </div>
  );
}
