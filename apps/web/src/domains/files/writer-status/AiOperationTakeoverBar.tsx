import { T, useGT } from "gt-react";

import { Button } from "~/ui/primitives/button";

import "./writer-status.css";

export type AiTakeoverPhase =
  | "agent"
  | "you"
  | "another"
  | "waiting"
  | "cleanup"
  | "idle"
  | "unknown";

export interface AiOperationTakeoverBarProps {
  readonly surface: "preview" | "device" | "terminal";
  readonly phase: AiTakeoverPhase;
  readonly actor?: string | null;
  readonly step?: string | null;
  /** Honest limit of what this surface can observe or seize. */
  readonly boundary?: string | null;
  readonly onTake?: (() => void) | undefined;
  readonly onRelease?: (() => void) | undefined;
  /** This connection is already seated and launcher cleanup is still pending. */
  readonly onRetryCleanup?: (() => void) | undefined;
  readonly onCancelHandoff?: (() => void) | undefined;
}

export function AiOperationTakeoverBar({
  surface,
  phase,
  actor,
  step,
  boundary,
  onTake,
  onRelease,
  onRetryCleanup,
  onCancelHandoff,
}: AiOperationTakeoverBarProps) {
  const gt = useGT();
  if (phase === "unknown" && !boundary) return null;
  if (phase === "waiting") {
    return (
      <div data-slot="ai-takeover-bar" data-surface={surface} data-phase="waiting" role="status">
        <span data-slot="ai-takeover-copy">
          <span>{gt("Waiting to confirm who can operate this device")}</span>
          {boundary ? <span data-slot="ai-takeover-boundary">{boundary}</span> : null}
        </span>
      </div>
    );
  }
  if (phase === "cleanup") {
    return (
      <div data-slot="ai-takeover-bar" data-surface={surface} data-phase="cleanup" role="status">
        <span data-slot="ai-takeover-copy">
          <span>
            {gt("You are seated on this device. The previous session did not finish closing.")}
          </span>
          {boundary ? <span data-slot="ai-takeover-boundary">{boundary}</span> : null}
        </span>
        {onRetryCleanup ? (
          <Button variant="secondary" size="xs" onClick={onRetryCleanup}>
            <T>Try closing the previous session again</T>
          </Button>
        ) : null}
        {onCancelHandoff ? (
          <Button variant="ghost" size="xs" onClick={onCancelHandoff}>
            <T>Cancel takeover and hand back</T>
          </Button>
        ) : null}
      </div>
    );
  }

  const actorLabel =
    actor && actor.trim().length > 0
      ? actor
      : phase === "you"
        ? gt("You")
        : phase === "agent"
          ? gt("AI")
          : phase === "another"
            ? gt("Another person")
            : gt("No AI operator");

  return (
    <div data-slot="ai-takeover-bar" data-surface={surface} data-phase={phase} role="status">
      <span data-slot="ai-takeover-copy">
        <span>
          {surface === "terminal"
            ? gt("{actor} is using this terminal", { actor: actorLabel })
            : surface === "device"
              ? gt("{actor} can operate this device", { actor: actorLabel })
              : gt("{actor} can operate this browser", { actor: actorLabel })}
        </span>
        {step ? <span data-slot="ai-takeover-step">{step}</span> : null}
        {boundary ? <span data-slot="ai-takeover-boundary">{boundary}</span> : null}
      </span>
      {onTake ? (
        <Button variant="secondary" size="xs" onClick={onTake}>
          <T>Pause AI and take over</T>
        </Button>
      ) : null}
      {onRelease ? (
        <Button variant="ghost" size="xs" onClick={onRelease}>
          <T>Hand back to AI</T>
        </Button>
      ) : null}
    </div>
  );
}
