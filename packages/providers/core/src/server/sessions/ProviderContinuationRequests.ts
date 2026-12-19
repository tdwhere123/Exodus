import type {
  MessageId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** Only durable delegated completions can wake a parent. Re-read the cohort before dispatch. */
export interface ProviderContinuationRequest {
  readonly recovery?: "startup";
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly delegatedCompletion: {
    readonly parentRunId: RunId;
    readonly generation: number;
    readonly messageId: MessageId;
  };
}

/** The server provides durable completion delivery. */
export class ProviderContinuationRequests extends Context.Reference<{
  readonly offer: (request: ProviderContinuationRequest) => Effect.Effect<void>;
}>("@exodus/provider-core/server/sessions/ProviderContinuationRequests", {
  defaultValue: () => ({ offer: () => Effect.void }),
}) {}
