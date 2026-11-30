import {
  createTimelineQueryInvoker,
  makeTimelineRulerRequest,
  makeTimelineWindowAroundTurnItemRequest,
} from "@exodus/client-runtime/conversation/timeline";
import { createEnvironmentRpcCommand } from "@exodus/client-runtime/transport/rpc";
import type {
  TimelineRulerRequest,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
} from "@exodus/contracts/conversation";
import { EXODUS_TIMELINE_QUERY_METHODS as methods } from "@exodus/contracts/protocol/rpc";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useAtomCommand } from "~/state/use-atom-command";

class TimelineQueryTransportError extends Schema.TaggedError<TimelineQueryTransportError>()(
  "TimelineQueryTransportError",
  {
    method: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Timeline query "${this.method}" failed.`;
  }
}

const readRuler = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "conversation-timeline-ruler",
  tag: methods.ruler,
});

const readWindow = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "conversation-timeline-window",
  tag: methods.windowAround,
});

export interface TimelineQueries {
  readonly latest: (signal: AbortSignal) => Promise<TimelineWindowAroundResponse | null>;
  readonly windowAround: (
    request: TimelineWindowAroundRequest,
    signal: AbortSignal,
  ) => Promise<TimelineWindowAroundResponse>;
}

const PAGE_SIZE = 40;

export function useTimelineQueries(
  environmentId: EnvironmentId,
  conversationId: ConversationId,
): TimelineQueries {
  const ruler = useAtomCommand(readRuler, { reportFailure: false });
  const windowAround = useAtomCommand(readWindow, { reportFailure: false });
  const queries = createTimelineQueryInvoker(<Req, Res>(method: string, input: Req) =>
    Effect.tryPromise({
      try: async (signal) => {
        const result =
          method === methods.ruler
            ? await ruler({ environmentId, input: input as TimelineRulerRequest }, { signal })
            : method === methods.windowAround
              ? await windowAround(
                  { environmentId, input: input as TimelineWindowAroundRequest },
                  { signal },
                )
              : undefined;
        if (!result) throw new Error(`Unsupported timeline query ${method}`);
        if (result._tag === "Failure") throw Cause.squash(result.cause);
        return result.value as Res;
      },
      catch: (cause) => new TimelineQueryTransportError({ method, cause }),
    }),
  );
  return {
    windowAround: (request, signal) => Effect.runPromise(queries.windowAround(request), { signal }),
    async latest(signal) {
      const snapshot = await Effect.runPromise(
        queries.ruler(makeTimelineRulerRequest({ conversationId, bucketCount: 512 })),
        { signal },
      );
      const bucket = snapshot.buckets.at(-1);
      if (!bucket) return null;
      // The representative can be any item in the last bucket.
      const window = await Effect.runPromise(
        queries.windowAround(
          makeTimelineWindowAroundTurnItemRequest({
            conversationId,
            bindingId: bucket.representativeBindingId,
            turnItemId: bucket.representativeTurnItemId,
            beforeCount: PAGE_SIZE - 1,
            afterCount: bucket.turnCount + PAGE_SIZE - 1,
          }),
        ),
        { signal },
      );
      return window;
    },
  };
}
