import * as Effect from "effect/Effect";

export interface FileToolPhaseNote {
  readonly phase: "start" | "end";
  readonly toolName: string;
  readonly args: unknown;
  readonly cwd: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
}

type FileToolPhaseListener = (note: FileToolPhaseNote) => Effect.Effect<void>;

let listener: FileToolPhaseListener | undefined;

export const setFileToolPhaseListener = (next: FileToolPhaseListener | undefined): void => {
  listener = next;
};

/** Pi file tools write inside the Pi process. The server only hears the phase. */
export const notePiFileToolPhase = (input: {
  readonly phase: "start" | "end";
  readonly toolName: unknown;
  readonly args: unknown;
  readonly cwd: string | null;
  readonly projectId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
}): Effect.Effect<void> => {
  if (input.cwd === null || input.cwd.length === 0 || typeof input.toolName !== "string") {
    return Effect.void;
  }
  const current = listener;
  if (current === undefined) return Effect.void;
  return current({
    phase: input.phase,
    toolName: input.toolName,
    args: input.args,
    cwd: input.cwd,
    projectId: input.projectId,
    threadId: input.threadId,
    runId: input.runId,
    attemptId: input.attemptId,
  }).pipe(Effect.ignore);
};
