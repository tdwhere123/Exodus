import { createTimelineCommands } from "@exodus/client-runtime/conversation/timeline";
import {
  createTimelineQueryInvoker,
  makeTimelineRulerRequest,
  makeTimelineWindowAroundTurnItemRequest,
  type TimelineQueryTransport,
} from "@exodus/client-runtime/conversation/timeline";
import type {
  TimelineRoomHistoryRequest,
  TimelineRoomHistoryResponse,
  TimelineRulerRequest,
  TimelineRulerResponse,
  TimelineSearchRequest,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
} from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { EXODUS_TIMELINE_QUERY_METHODS as methods } from "@exodus/contracts/protocol/rpc";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useAtomCommand } from "~/rpc/atomHooks";

export class TimelineQueryTransportError extends Schema.TaggedError<TimelineQueryTransportError>()(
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

const { readRuler, readWindow, readSearch, readRoomHistory } =
  createTimelineCommands(connectionAtomRuntime);

export { readSearch as readTimelineSearch };

export type TimelineSearchTransport = Pick<
  TimelineQueryTransport<TimelineQueryTransportError>,
  "search"
>;

export interface TimelineLatestSnapshot {
  readonly ruler: TimelineRulerResponse;
  readonly window: TimelineWindowAroundResponse | null;
}

export interface TimelineQueries {
  readonly latest: (signal: AbortSignal) => Promise<TimelineWindowAroundResponse | null>;
  readonly latestSnapshot?: (signal: AbortSignal) => Promise<TimelineLatestSnapshot>;
  readonly windowAround: (
    request: TimelineWindowAroundRequest,
    signal: AbortSignal,
  ) => Promise<TimelineWindowAroundResponse>;
  readonly roomHistory?: (
    request: TimelineRoomHistoryRequest,
    signal: AbortSignal,
  ) => Promise<TimelineRoomHistoryResponse>;
  readonly searchTransport?: TimelineSearchTransport | undefined;
}

const PAGE_SIZE = 40;

export function useTimelineQueries(
  environmentId: EnvironmentId,
  conversationId: ConversationId,
): TimelineQueries {
  const ruler = useAtomCommand(readRuler, { reportFailure: false });
  const windowAround = useAtomCommand(readWindow, { reportFailure: false });
  const search = useAtomCommand(readSearch, { reportFailure: false });
  const roomHistory = useAtomCommand(readRoomHistory, { reportFailure: false });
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
              : method === methods.search
                ? await search({ environmentId, input: input as TimelineSearchRequest }, { signal })
                : method === methods.roomHistory
                  ? await roomHistory(
                      { environmentId, input: input as TimelineRoomHistoryRequest },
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

  async function latestSnapshot(signal: AbortSignal): Promise<TimelineLatestSnapshot> {
    const snapshot = await Effect.runPromise(
      queries.ruler(makeTimelineRulerRequest({ conversationId, bucketCount: 512 })),
      { signal },
    );
    const bucket = snapshot.buckets.at(-1);
    if (!bucket) return { ruler: snapshot, window: null };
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
    return { ruler: snapshot, window };
  }

  return {
    windowAround: (request, signal) => Effect.runPromise(queries.windowAround(request), { signal }),
    roomHistory: (request, signal) => Effect.runPromise(queries.roomHistory(request), { signal }),
    latestSnapshot,
    latest: async (signal) => (await latestSnapshot(signal)).window,
    searchTransport: { search: queries.search },
  };
}
