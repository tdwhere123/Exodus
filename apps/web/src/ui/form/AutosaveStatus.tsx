import { T } from "gt-react";

import { cn } from "../cn";
import { Check, WarningCircle } from "../icons";
import "./form.css";

export type AutosaveState = "idle" | "saving" | "saved" | "error";

export interface AutosaveStatusProps {
  readonly status: AutosaveState;
  readonly errorMessage?: string;
  readonly className?: string;
}

/** Ultra-quiet inline save state; the live region stays mounted (empty when idle) so changes announce. */
export function AutosaveStatus({ status, errorMessage, className }: AutosaveStatusProps) {
  return (
    <span
      role="status"
      aria-live="polite"
      data-slot="autosave-status"
      data-status={status}
      className={cn(className)}
    >
      {status === "saving" ? (
        <span key="saving" data-slot="autosave-status-message">
          <T>Saving…</T>
        </span>
      ) : null}
      {status === "saved" ? (
        <span key="saved" data-slot="autosave-status-message">
          <Check aria-hidden="true" data-slot="autosave-status-icon" />
          <T>Saved</T>
        </span>
      ) : null}
      {status === "error" ? (
        <span key="error" data-slot="autosave-status-message">
          <WarningCircle aria-hidden="true" data-slot="autosave-status-icon" />
          <T>Couldn't save</T>
          {errorMessage ? <span data-slot="autosave-status-detail">{errorMessage}</span> : null}
        </span>
      ) : null}
    </span>
  );
}
