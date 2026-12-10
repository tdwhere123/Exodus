import { RunId, RunAttemptId, NodeId, type ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  ProviderAdapterOpenSessionError,
  ProviderAdapterTurnStartError,
} from "../../policy/runtime/providerRuntimeErrors.ts";
import { knownProviderFailureMessage } from "@exodus/provider-core/server/failure";

export class ProviderTurnStartError extends Schema.TaggedError<ProviderTurnStartError>()(
  "ProviderTurnStartError",
  {
    runId: RunId,
    cause: Schema.optional(Schema.Defect()),
    attemptId: Schema.optional(RunAttemptId),
    rootNodeId: Schema.optional(NodeId),
  },
) {}

export const isProviderTurnStartError = Schema.is(ProviderTurnStartError);
export const isProviderAdapterOpenSessionError = Schema.is(ProviderAdapterOpenSessionError);

/**
 * Exodus refuses these before it reads the prompt: launch preparation that cannot complete.
 * A refused prompt should keep the native session for the next turn.
 */
const PROMPT_REFUSAL_TAGS = ["ExodusTurnPrepareError"] as const;

export const refusedBeforePrompt = (error: unknown): boolean =>
  PROMPT_REFUSAL_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (Predicate.hasProperty(error, "cause") && refusedBeforePrompt(error.cause));

export const isAdapterTurnStartError = Schema.is(ProviderAdapterTurnStartError);

/** Missing execution records cannot be repaired by retrying a start. */
export class ProviderTurnStartRunStateMissingError extends Schema.TaggedError<ProviderTurnStartRunStateMissingError>()(
  "ProviderTurnStartRunStateMissingError",
  {
    runId: RunId,
  },
) {}

export const isProviderTurnStartRunStateMissingError = Schema.is(
  ProviderTurnStartRunStateMissingError,
);

export const RESUME_PROMPT = "Continue where you left off.";

export const START_GAVE_UP_MESSAGE =
  "Exodus could not start this turn. Send the message again; if it keeps failing, check the server logs.";

export const startFailureMessage = (error: Error): string => {
  const nestedCause = "cause" in error ? error.cause : undefined;
  return (
    knownProviderFailureMessage(error) ??
    (nestedCause instanceof Error
      ? nestedCause.message
      : typeof nestedCause === "string"
        ? nestedCause
        : error.message)
  );
};
export interface ProviderTurnStartServiceV2Shape {
  readonly start: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly willRetry?: boolean;
  }) => Effect.Effect<void, ProviderTurnStartError>;
  readonly failStartingRun: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly attemptId: RunAttemptId;
    readonly rootNodeId: NodeId;
  }) => Effect.Effect<void, ProviderTurnStartError | ProviderTurnStartRunStateMissingError>;
}
export const mapTurnStartError =
  <E>(keep: (cause: unknown) => cause is E) =>
  <A, C, R>(effect: Effect.Effect<A, C, R>, { runId }: { readonly runId: RunId }) =>
    effect.pipe(
      Effect.mapError((cause) =>
        keep(cause) ? cause : new ProviderTurnStartError({ runId, cause }),
      ),
    );
export type TurnStartInput = Parameters<ProviderTurnStartServiceV2Shape["start"]>[0];
