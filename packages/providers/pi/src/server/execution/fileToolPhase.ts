import * as Effect from "effect/Effect";

export interface FileToolPhaseNote {
  readonly phase: "start" | "end";
  readonly succeeded?: boolean;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  readonly cwd: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
}

type FileToolPhaseListener = (note: FileToolPhaseNote) => Effect.Effect<void>;

type FileWriterAttempt = Pick<FileToolPhaseNote, "threadId" | "runId" | "attemptId">;
type FileWriterSettledListener = (attempt: FileWriterAttempt) => Effect.Effect<void>;

let listener: FileToolPhaseListener | undefined;
let settledListener: FileWriterSettledListener | undefined;

export const setFileToolPhaseListener = (
  next: FileToolPhaseListener | undefined,
  onSettled?: FileWriterSettledListener,
): void => {
  listener = next;
  settledListener = onSettled;
};

/** The turn is finished even if the native tool never emitted its end event. */
export const notePiFileWriterAttemptSettled = (attempt: FileWriterAttempt): Effect.Effect<void> =>
  settledListener?.(attempt).pipe(Effect.ignore) ?? Effect.void;

/** Project file tools write inside Pi. Personal scratch files have no project lease;
 * their filesystem authorization and ordinary tool events are independent. */
export const notePiFileToolPhase = (input: {
  readonly phase: "start" | "end";
  readonly succeeded?: boolean;
  readonly toolCallId: string | undefined;
  readonly toolName: unknown;
  readonly args: unknown;
  readonly cwd: string | null;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
}): Effect.Effect<void> => {
  if (
    !input.toolCallId ||
    !input.projectId ||
    input.cwd === null ||
    input.cwd.length === 0 ||
    typeof input.toolName !== "string"
  ) {
    return Effect.void;
  }
  const current = listener;
  if (current === undefined) return Effect.void;
  return current({
    phase: input.phase,
    toolCallId: input.toolCallId,
    ...(input.phase === "end" ? { succeeded: input.succeeded === true } : {}),
    toolName: input.toolName,
    args: input.args,
    cwd: input.cwd,
    projectId: input.projectId,
    threadId: input.threadId,
    runId: input.runId,
    attemptId: input.attemptId,
  }).pipe(Effect.ignore);
};
