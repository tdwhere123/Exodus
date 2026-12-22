import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useRef, useState } from "react";
import {
  PULL_REQUEST_REACTION_ORDER,
  pullRequestReactionEmoji,
  pullRequestReactionName,
} from "@exodus/client-runtime/workspace/source-control/pull-request/reactions";
import type { PullRequestReaction, PullRequestReactionContent } from "@exodus/contracts/workspace";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { formatEnvironmentQueryError } from "~/rpc/environmentQuery";
import { Button } from "~/ui/primitives/button";
import { Bug, GitPullRequest } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";

export function SourceControlBrowserToolbar({
  view,
  onSwitch,
  actions,
  children,
}: {
  readonly view: "pr" | "issue";
  readonly onSwitch: (() => void) | undefined;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <>
      {onSwitch && (
        <header data-slot="pr-toolbar">
          <SegmentedControl<"pr" | "issue">
            variant="text"
            ariaLabel={gt("Source control views")}
            size="sm"
            items={[
              {
                id: "pr",
                label: <T>Pull Requests</T>,
                icon: <GitPullRequest size={13} aria-hidden="true" />,
              },
              { id: "issue", label: <T>Issues</T>, icon: <Bug size={13} aria-hidden="true" /> },
            ]}
            value={view}
            onValueChange={(next) => {
              if (next !== view) onSwitch();
            }}
          />
          {actions}
        </header>
      )}
      <div data-slot="sc-browser-controls">
        {children}
        {!onSwitch && actions}
      </div>
    </>
  );
}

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
    <p
      role="status"
      className="px-3 py-2 text-(length:--ex-text-caption) text-(color:--ex-text-muted)"
    >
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
  const gt = useGT();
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
        placeholder={gt("Write a comment…")}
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
          <span
            key={content}
            className="inline-flex items-center gap-1 rounded-(--ex-radius-pill) bg-(--ex-well-bg) px-2 py-0.5 text-(length:--ex-text-caption) tabular-nums text-(color:--ex-text-muted)"
          >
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
