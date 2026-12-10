import * as Schema from "effect/Schema";

import { DottedPatternTooLongError } from "../page/redaction.ts";
import { BrowserControlInterrupted } from "../state/sessionControl.ts";

const isBrowserControlInterrupted = Schema.is(BrowserControlInterrupted);

export class PreviewHostOperationError extends Schema.TaggedError<PreviewHostOperationError>()(
  "PreviewHostOperationError",
  {
    tag: Schema.String,
    message: Schema.String,
    detail: Schema.optional(Schema.Unknown),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isPreviewHostOperationError = Schema.is(PreviewHostOperationError);

/** Strips ANSI CSI/OSC escape sequences (e.g. dimmed Playwright call-log diagnostics). */
const stripAnsiControlSequences = (text: string): string =>
  text.replace(
    /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]|\u009b[0-?]*[ -/]*[@-~]/g,
    "",
  );

/** Playwright puts why an element was not actionable in its call log, below the first line. */
export const withActionabilityReason = (message: string, cause: Error): string => {
  const reason = stripAnsiControlSequences(cause.message)
    .split("\n")
    .map((line) => line.trim())
    .findLast((line) => line.startsWith("- element is "))
    ?.slice(2);
  return reason === undefined ? message : `${message} Playwright last saw: ${reason}.`;
};

export const toOperationError = (cause: unknown, timeoutMs?: number): PreviewHostOperationError => {
  if (isBrowserControlInterrupted(cause)) {
    return new PreviewHostOperationError({
      tag: "PreviewAutomationControlInterruptedError",
      message: cause.message,
      detail: cause.reason,
    });
  }
  if (isPreviewHostOperationError(cause)) return cause;
  if (cause instanceof DottedPatternTooLongError) {
    return new PreviewHostOperationError({
      tag: cause.tag,
      message: cause.message,
    });
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  const firstLine = message.split("\n")[0] ?? message;
  if (cause instanceof Error && cause.name === "TimeoutError") {
    return new PreviewHostOperationError({
      tag: "PreviewAutomationTimeoutError",
      message: withActionabilityReason(firstLine, cause),
      detail: timeoutMs === undefined ? undefined : { timeoutMs },
    });
  }
  if (/while parsing selector|Unknown engine|Unexpected token/i.test(message)) {
    return new PreviewHostOperationError({
      tag: "PreviewAutomationInvalidSelectorError",
      message: firstLine,
    });
  }
  if (/not an <input>|not editable|not an editable/i.test(message)) {
    return new PreviewHostOperationError({
      tag: "PreviewAutomationTargetNotEditableError",
      message: firstLine,
    });
  }
  return new PreviewHostOperationError({
    tag: "PreviewAutomationExecutionError",
    message: firstLine,
  });
};

export type PreviewAutomationResponseOutcome =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly error: {
        readonly _tag: string;
        readonly message: string;
        readonly detail?: unknown;
      };
    };

export const formatPreviewHostFailure = (
  error: PreviewHostOperationError,
): Extract<PreviewAutomationResponseOutcome, { readonly ok: false }> => ({
  ok: false,
  error: {
    _tag: error.tag,
    message: error.message,
    ...(error.detail === undefined ? {} : { detail: error.detail }),
  },
});
