// @effect-diagnostics globalTimers:off -- Unresponsive-script probes race Playwright/Electron debugger promises outside Effect timers.
import type { PreviewAutomationRequest } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { STILL_IMAGE_PAINT_WORLD, stillImagePaintProbeExpression } from "../page/scripts.ts";
import {
  PREVIEW_BUSY_PAGE_PROBE_MS,
  PREVIEW_CAPTURE_PAGE_ATTEMPT_TIMEOUT_MS,
} from "../state/navigation.ts";
import {
  formatPreviewHostFailure,
  toOperationError,
  type PreviewAutomationResponseOutcome,
  type PreviewHostOperationError,
} from "./errors.ts";

export type PreviewHostDebuggerCommandSender = (
  method: string,
  params?: Record<string, unknown>,
) => Promise<unknown>;

export interface PreviewHostPort {
  readonly runOperation: (
    request: PreviewAutomationRequest,
    deadlineMs: number,
  ) => Promise<unknown>;
}

/**
 * A same-site navigation reuses the renderer, so it never commits while a page script holds it.
 * Call before starting the navigation: Chrome does not deliver a terminate once one is pending.
 */
export const terminateUnresponsiveScript = async (
  sendCommand: PreviewHostDebuggerCommandSender,
  options?: { readonly budgetMs?: number | undefined; readonly probeMs?: number | undefined },
): Promise<boolean> => {
  const probeMs = options?.probeMs ?? PREVIEW_BUSY_PAGE_PROBE_MS;
  const budgetMs = options?.budgetMs ?? Number.POSITIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = sendCommand("Runtime.evaluate", { expression: "0" }).then(
    () => true,
    () => true,
  );
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.min(budgetMs, probeMs));
  });
  const responsive = await Promise.race([answered, expired]).finally(() => clearTimeout(timer));
  // Not awaited: a renderer blocked on something other than script may never acknowledge it.
  if (!responsive) void sendCommand("Runtime.terminateExecution").catch(() => undefined);
  return responsive;
};

/** Effect-clock variant for callers whose tests advance virtual `TestClock` timers. */
export const terminateUnresponsiveScriptEffect = Effect.fn(
  "PreviewHost.terminateUnresponsiveScript",
)(function* (sendCommand: PreviewHostDebuggerCommandSender, probeMs = PREVIEW_BUSY_PAGE_PROBE_MS) {
  const answered = yield* Effect.promise(() =>
    sendCommand("Runtime.evaluate", { expression: "0" }).then(
      () => undefined,
      () => undefined,
    ),
  ).pipe(Effect.timeoutOption(probeMs));
  if (Option.isSome(answered)) return true;
  // Not awaited: a renderer blocked on something other than script may never acknowledge it.
  yield* Effect.sync(() => {
    void sendCommand("Runtime.terminateExecution").catch(() => undefined);
  });
  return false;
});

/** Confirms two animation-frame paint boundaries in an isolated world so hidden guests flush pixels. */
export const probeStillImagePaint = Effect.fn("PreviewHost.probeStillImagePaint")(function* <E>(
  send: (method: string, params?: Record<string, unknown>) => Effect.Effect<unknown, E>,
  makeError: (message: string) => E,
  timeoutMs = PREVIEW_CAPTURE_PAGE_ATTEMPT_TIMEOUT_MS,
) {
  const tree = (yield* send("Page.getFrameTree")) as
    | { readonly frameTree?: { readonly frame?: { readonly id?: string } } }
    | undefined;
  const frameId = tree?.frameTree?.frame?.id;
  if (typeof frameId !== "string") {
    return yield* Effect.fail(makeError("The preview paint frame is unavailable."));
  }
  const world = (yield* send("Page.createIsolatedWorld", {
    frameId,
    worldName: STILL_IMAGE_PAINT_WORLD,
  })) as { readonly executionContextId?: number } | undefined;
  if (typeof world?.executionContextId !== "number") {
    return yield* Effect.fail(makeError("The preview paint context is unavailable."));
  }
  const response = (yield* send("Runtime.evaluate", {
    expression: stillImagePaintProbeExpression(timeoutMs),
    contextId: world.executionContextId,
    awaitPromise: true,
    returnByValue: true,
  })) as
    | { readonly result?: { readonly value?: unknown }; readonly exceptionDetails?: unknown }
    | undefined;
  if (response?.exceptionDetails || response?.result?.value !== true) {
    return yield* Effect.fail(makeError("The preview paint boundary was not confirmed."));
  }
});

export const toPreviewAutomationResponseOutcome = (
  effect: Effect.Effect<unknown, PreviewHostOperationError>,
): Effect.Effect<PreviewAutomationResponseOutcome> =>
  Effect.match(effect, {
    onSuccess: (result) => ({ ok: true as const, result }),
    onFailure: formatPreviewHostFailure,
  });

export const executePreviewHostOperation = (
  host: PreviewHostPort,
  request: PreviewAutomationRequest,
  deadlineMs: number,
  onFinally?: () => void,
): Effect.Effect<PreviewAutomationResponseOutcome> =>
  toPreviewAutomationResponseOutcome(
    Effect.tryPromise({
      try: () => {
        const run = host.runOperation(request, deadlineMs);
        return onFinally ? run.finally(onFinally) : run;
      },
      catch: (cause) => toOperationError(cause),
    }),
  );
