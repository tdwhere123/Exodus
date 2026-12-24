import { T, useGT } from "gt-react";
import { ArrowClockwise, WarningCircle } from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { Spinner } from "~/ui/layout/spinner";
import { Button } from "~/ui/primitives/button";
import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@exodus/client-runtime/transport/rpc";
import type { TerminalBufferState } from "@exodus/client-runtime/workspace";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import type { AsyncResult } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import { formatEnvironmentQueryError } from "~/rpc/environmentQuery";

const TERMINAL_CLOSE_TIMEOUT_MS = 10_000;

export type TerminalCloseCheckResult = "unknown" | "running";

export type TerminalTerminationPhase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "closing";
      readonly attempt: number;
      readonly fromUnknown?: boolean | undefined;
    }
  | {
      readonly kind: "unknown";
      readonly attempt: number;
      readonly checking: boolean;
      readonly checkResult: TerminalCloseCheckResult;
      readonly message: string | null;
    }
  | { readonly kind: "exited" };

function failureTag(cause: Cause.Cause<unknown>): string | null {
  const failure = Cause.squash(cause);
  if (failure !== null && typeof failure === "object" && "_tag" in failure) {
    const tag = (failure as { readonly _tag?: unknown })._tag;
    return typeof tag === "string" ? tag : null;
  }
  return null;
}

const UNKNOWN_CLOSE_FAILURE_TAGS = new Set([
  "EnvironmentRpcUnavailableError",
  "RpcClientError",
  "TimeoutException",
]);

/**
 * Distinguishes an uncertain close outcome (timeout, interruption, transport disconnect)
 * from a definitive Host rejection/error.
 */
export function classifyTerminalCloseFailure(
  result: AsyncResult.Failure<unknown, unknown>,
  timedOut: boolean,
): "unknown" | "failed" {
  if (timedOut || isAtomCommandInterrupted(result)) return "unknown";
  const tag = failureTag(result.cause);
  if (tag !== null && UNKNOWN_CLOSE_FAILURE_TAGS.has(tag)) return "unknown";
  return "failed";
}

/**
 * Interprets a read-only terminal.observe response without ever auto-opening a new shell.
 */
export function classifyTerminalObserveResult(
  result: AtomCommandResult<TerminalBufferState, unknown>,
): "exited" | "running" | "unknown" {
  if (result._tag === "Success") {
    if (result.value.version <= 0) return "unknown";
    const status = result.value.status;
    if (status === "closed" || status === "exited") return "exited";
    if (status === "running" || status === "starting") return "running";
    return "unknown";
  }
  if (failureTag(result.cause) === "TerminalSessionLookupError") {
    return "exited";
  }
  return "unknown";
}

export interface TerminalTerminationTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly terminalId: string;
}

export interface UseTerminalTerminationInput {
  readonly target: TerminalTerminationTarget | null;
  readonly closeTerminal: (
    value: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
    },
    call?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly observeTerminal: (
    value: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly threadId: ThreadId; readonly terminalId: string };
    },
    call?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<AtomCommandResult<TerminalBufferState, unknown>>;
  readonly onCloseFailed: (message: string, targetKey: string) => void;
  readonly messages: {
    readonly timedOut: string;
    readonly stillRunning: string;
    readonly unableToConfirm: string;
  };
  readonly closeTimeoutMs?: number | undefined;
  readonly observeTimeoutMs?: number | undefined;
}

export function useTerminalTermination(input: UseTerminalTerminationInput) {
  const {
    target,
    closeTerminal,
    observeTerminal,
    onCloseFailed,
    messages,
    closeTimeoutMs = TERMINAL_CLOSE_TIMEOUT_MS,
    observeTimeoutMs = TERMINAL_CLOSE_TIMEOUT_MS,
  } = input;

  const targetKey = target?.key ?? null;
  const [record, setRecord] = useState<{
    readonly key: string;
    readonly phase: TerminalTerminationPhase;
  } | null>(null);
  const attemptRef = useRef(0);
  const activeTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  const clearPendingCloseTimer = () => {
    if (activeTimerRef.current !== null) {
      globalThis.clearTimeout(activeTimerRef.current);
      activeTimerRef.current = null;
    }
    activeAbortRef.current = null;
  };

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- aborts in-flight close/observe timers on unmount or target switch
  useEffect(() => {
    const boundKey = targetKey;
    return () => {
      if (boundKey === null && activeAbortRef.current === null && activeTimerRef.current === null) {
        return;
      }
      attemptRef.current += 1;
      activeAbortRef.current?.abort();
      if (activeTimerRef.current !== null) {
        globalThis.clearTimeout(activeTimerRef.current);
        activeTimerRef.current = null;
      }
      activeAbortRef.current = null;
    };
  }, [targetKey]);

  const phase: TerminalTerminationPhase =
    targetKey !== null && record?.key === targetKey ? record.phase : { kind: "idle" };

  const confirmExited = () => {
    if (targetKey === null || phase.kind === "exited") return;
    attemptRef.current += 1;
    activeAbortRef.current?.abort();
    clearPendingCloseTimer();
    setRecord({ key: targetKey, phase: { kind: "exited" } });
  };

  const verifyOriginalSession = (
    currentTarget: TerminalTerminationTarget,
    attempt: number,
    initialMessage: string | null = null,
  ) => {
    activeAbortRef.current?.abort();
    clearPendingCloseTimer();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    let observeTimedOut = false;
    activeTimerRef.current = globalThis.setTimeout(() => {
      observeTimedOut = true;
      controller.abort();
    }, observeTimeoutMs);
    setRecord({
      key: currentTarget.key,
      phase: {
        kind: "unknown",
        attempt,
        checking: true,
        checkResult: "unknown",
        message: initialMessage,
      },
    });
    void observeTerminal(
      {
        environmentId: currentTarget.environmentId,
        input: {
          threadId: currentTarget.threadId,
          terminalId: currentTarget.terminalId,
        },
      },
      { signal: controller.signal },
    ).then((observeResult) => {
      if (activeAbortRef.current === controller) {
        clearPendingCloseTimer();
      }
      if (attemptRef.current !== attempt) return;
      const verdict = observeTimedOut ? "unknown" : classifyTerminalObserveResult(observeResult);
      if (verdict === "exited") {
        setRecord({ key: currentTarget.key, phase: { kind: "exited" } });
        return;
      }
      if (verdict === "running") {
        setRecord({
          key: currentTarget.key,
          phase: {
            kind: "unknown",
            attempt,
            checking: false,
            checkResult: "running",
            message: messages.stillRunning,
          },
        });
        return;
      }
      setRecord({
        key: currentTarget.key,
        phase: {
          kind: "unknown",
          attempt,
          checking: false,
          checkResult: "unknown",
          message: observeTimedOut
            ? (initialMessage ?? messages.timedOut)
            : observeResult._tag === "Failure"
              ? isAtomCommandInterrupted(observeResult)
                ? (initialMessage ?? messages.unableToConfirm)
                : formatEnvironmentQueryError(observeResult.cause)
              : (initialMessage ?? messages.unableToConfirm),
        },
      });
    });
  };

  const terminate = () => {
    if (target === null || phase.kind === "closing") return;
    clearPendingCloseTimer();
    const attempt = ++attemptRef.current;
    const controller = new AbortController();
    activeAbortRef.current = controller;
    let timedOut = false;
    activeTimerRef.current = globalThis.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, closeTimeoutMs);

    const fromUnknown = phase.kind === "unknown";
    const previousCheckResult: TerminalCloseCheckResult =
      phase.kind === "unknown" ? phase.checkResult : "unknown";
    setRecord({ key: target.key, phase: { kind: "closing", attempt, fromUnknown } });

    void closeTerminal(
      {
        environmentId: target.environmentId,
        input: {
          threadId: target.threadId,
          terminalId: target.terminalId,
        },
      },
      { signal: controller.signal },
    ).then((result) => {
      if (activeAbortRef.current === controller) {
        clearPendingCloseTimer();
      }
      if (attemptRef.current !== attempt) return;
      if (result._tag === "Success") {
        setRecord({ key: target.key, phase: { kind: "exited" } });
        return;
      }
      if (classifyTerminalCloseFailure(result, timedOut) === "unknown") {
        const initialMessage = timedOut
          ? messages.timedOut
          : formatEnvironmentQueryError(result.cause);
        verifyOriginalSession(target, attempt, initialMessage);
        return;
      }
      const failureMessage = formatEnvironmentQueryError(result.cause);
      if (fromUnknown) {
        setRecord({
          key: target.key,
          phase: {
            kind: "unknown",
            attempt,
            checking: false,
            checkResult: previousCheckResult,
            message: failureMessage,
          },
        });
        return;
      }
      setRecord({ key: target.key, phase: { kind: "idle" } });
      onCloseFailed(failureMessage, target.key);
    });
  };

  const checkStatus = () => {
    if (target === null) return;
    const attempt = ++attemptRef.current;
    verifyOriginalSession(target, attempt);
  };

  const reset = () => {
    attemptRef.current += 1;
    activeAbortRef.current?.abort();
    clearPendingCloseTimer();
    if (targetKey !== null) {
      setRecord({ key: targetKey, phase: { kind: "idle" } });
    } else {
      setRecord(null);
    }
  };

  return {
    phase,
    terminate,
    checkStatus,
    confirmExited,
    reset,
  };
}

export function TerminalCloseUnknownState(props: {
  readonly checking?: boolean | undefined;
  readonly checkResult?: TerminalCloseCheckResult | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly onReconnect?: (() => void) | undefined;
  readonly onCheckCloseStatus?: (() => void) | undefined;
  readonly onTerminate?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div data-slot="terminal-centered-state" role="status">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            {props.checking ? <Spinner size="md" /> : <WarningCircle />}
          </EmptyMedia>
          <EmptyTitle>
            {props.checking ? (
              <T>Checking terminal status</T>
            ) : props.checkResult === "running" ? (
              <T>Terminal still running</T>
            ) : (
              <T>Unable to confirm terminal exit</T>
            )}
          </EmptyTitle>
          <EmptyDescription>
            {props.checking
              ? (props.errorMessage ?? <T>Verifying whether the original session exited…</T>)
              : props.checkResult === "running"
                ? (props.errorMessage ??
                  gt("Termination timed out. The original session is still running."))
                : (props.errorMessage ?? gt("Could not verify whether the terminal exited."))}
          </EmptyDescription>
        </EmptyHeader>
        {!props.checking && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {props.checkResult === "running" && props.onReconnect && (
              <Button variant="secondary" size="sm" onClick={props.onReconnect}>
                <T>Return to session</T>
              </Button>
            )}
            {props.checkResult !== "running" && props.onCheckCloseStatus && (
              <Button variant="secondary" size="sm" onClick={props.onCheckCloseStatus}>
                <ArrowClockwise />
                <T>Check status</T>
              </Button>
            )}
            {props.onTerminate && (
              <Button variant="destructive" size="sm" onClick={props.onTerminate}>
                <T>Terminate session</T>
              </Button>
            )}
          </div>
        )}
      </Empty>
    </div>
  );
}

export function TerminalClosingState() {
  return (
    <div data-slot="terminal-centered-state" role="status">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Spinner size="md" />
          </EmptyMedia>
          <EmptyTitle>
            <T>Closing terminal</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Waiting for host to confirm termination…</T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}
