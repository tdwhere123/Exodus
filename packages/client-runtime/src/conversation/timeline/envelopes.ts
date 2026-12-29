import type { EnvironmentAuthorizationError } from "@exodus/contracts/access";
import type {
  TurnItemId,
  AnchorId,
  BindingId,
  ConversationId,
  EntityVersion,
  IsoDateTime,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import {
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  type MessageId,
  type TimelineQueryError,
  type TimelineRoomHistoryRequest,
  type TimelineRoomHistoryResponse,
  type TimelineRulerRequest,
  type TimelineRulerResponse,
  type TimelineSearchRequest,
  type TimelineSearchResponse,
  type TimelineWindowAroundRequest,
  type TimelineWindowAroundResponse,
  type TimelineWindowCursor,
} from "@exodus/contracts/conversation";
import { EXODUS_TIMELINE_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type * as Effect from "effect/Effect";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

export const makeChapterCreateMarkEnvelope = (input: {
  readonly requestId: string;
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId | null;
  readonly title: string;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ChapterCreateMarkCommand,
    payload: {
      conversationId: input.conversationId,
      bindingId: input.bindingId,
      turnItemId: input.turnItemId,
      title: input.title,
    },
  });

export const makeChapterRenameMarkEnvelope = (input: {
  readonly requestId: string;
  readonly anchorId: AnchorId;
  readonly title: string;
  readonly expectedVersion: EntityVersion;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ChapterRenameMarkCommand,
    payload: {
      anchorId: input.anchorId,
      title: input.title,
      expectedVersion: input.expectedVersion,
    },
  });

export const makeChapterDeleteMarkEnvelope = (input: {
  readonly requestId: string;
  readonly anchorId: AnchorId;
  readonly expectedVersion: EntityVersion;
}) =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ChapterDeleteMarkCommand,
    payload: {
      anchorId: input.anchorId,
      expectedVersion: input.expectedVersion,
    },
  });

export const makeTimelineRulerRequest = (input: {
  readonly conversationId: ConversationId;
  readonly bucketCount?: number;
}): TimelineRulerRequest => ({
  conversationId: input.conversationId,
  ...(input.bucketCount === undefined ? {} : { bucketCount: input.bucketCount }),
});

export const makeTimelineWindowAroundAnchorRequest = (input: {
  readonly conversationId: ConversationId;
  readonly matterId?: string;
  readonly anchorId: AnchorId;
  readonly beforeCount?: number;
  readonly afterCount?: number;
}): TimelineWindowAroundRequest => ({
  conversationId: input.conversationId,
  ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
  anchorId: input.anchorId,
  ...(input.beforeCount === undefined ? {} : { beforeCount: input.beforeCount }),
  ...(input.afterCount === undefined ? {} : { afterCount: input.afterCount }),
});

export const makeTimelineWindowAroundTurnItemRequest = (input: {
  readonly conversationId: ConversationId;
  readonly matterId?: string;
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId;
  readonly beforeCount?: number;
  readonly afterCount?: number;
}): TimelineWindowAroundRequest => ({
  conversationId: input.conversationId,
  ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
  bindingId: input.bindingId,
  turnItemId: input.turnItemId,
  ...(input.beforeCount === undefined ? {} : { beforeCount: input.beforeCount }),
  ...(input.afterCount === undefined ? {} : { afterCount: input.afterCount }),
});

export const makeTimelineWindowPageRequest = (input: {
  readonly conversationId: ConversationId;
  readonly matterId?: string;
  readonly cursor: TimelineWindowCursor;
  readonly direction: "older" | "newer";
  readonly limit?: number;
}): TimelineWindowAroundRequest => ({
  conversationId: input.conversationId,
  ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
  cursor: input.cursor,
  direction: input.direction,
  ...(input.limit === undefined ? {} : { limit: input.limit }),
});

export const makeTimelineSearchRequest = (input: {
  readonly conversationId: ConversationId;
  readonly matterId?: string;
  readonly query: string;
  readonly from?: IsoDateTime;
  readonly to?: IsoDateTime;
  readonly bindingId?: BindingId;
  readonly limit?: number;
  readonly cursor?: TimelineWindowCursor | null;
  readonly order?: "chronological" | "newest_first";
}): TimelineSearchRequest => ({
  conversationId: input.conversationId,
  ...(input.matterId === undefined ? {} : { matterId: input.matterId }),
  query: input.query,
  ...(input.from === undefined ? {} : { from: input.from }),
  ...(input.to === undefined ? {} : { to: input.to }),
  ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
  ...(input.limit === undefined ? {} : { limit: input.limit }),
  ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
  ...(input.order === undefined ? {} : { order: input.order }),
});

export const makeTimelineRoomHistoryRequest = (input: {
  readonly roomId: RoomId;
  readonly beforeSeq?: number;
  readonly afterSeq?: number;
  readonly aroundSeq?: number;
  readonly messageId?: MessageId;
  readonly limit?: number;
  readonly beforeCount?: number;
  readonly afterCount?: number;
  readonly includeDeleted?: boolean;
}): TimelineRoomHistoryRequest => ({
  roomId: input.roomId,
  ...(input.beforeSeq === undefined ? {} : { beforeSeq: input.beforeSeq }),
  ...(input.afterSeq === undefined ? {} : { afterSeq: input.afterSeq }),
  ...(input.aroundSeq === undefined ? {} : { aroundSeq: input.aroundSeq }),
  ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
  ...(input.limit === undefined ? {} : { limit: input.limit }),
  ...(input.beforeCount === undefined ? {} : { beforeCount: input.beforeCount }),
  ...(input.afterCount === undefined ? {} : { afterCount: input.afterCount }),
  ...(input.includeDeleted === undefined ? {} : { includeDeleted: input.includeDeleted }),
});

export type TimelineQueryRpcFailure =
  | TimelineQueryError
  | EnvironmentAuthorizationError
  | InternalFault;

export interface TimelineQueryTransport<E = TimelineQueryRpcFailure> {
  readonly ruler: (request: TimelineRulerRequest) => Effect.Effect<TimelineRulerResponse, E>;
  readonly windowAround: (
    request: TimelineWindowAroundRequest,
  ) => Effect.Effect<TimelineWindowAroundResponse, E>;
  readonly search: (request: TimelineSearchRequest) => Effect.Effect<TimelineSearchResponse, E>;
  readonly roomHistory: (
    request: TimelineRoomHistoryRequest,
  ) => Effect.Effect<TimelineRoomHistoryResponse, E>;
}

export function createTimelineQueryInvoker<E = TimelineQueryRpcFailure>(
  request: <Req, Res>(method: string, payload: Req) => Effect.Effect<Res, E>,
): TimelineQueryTransport<E> {
  return {
    ruler: (payload) => request(EXODUS_TIMELINE_QUERY_METHODS.ruler, payload),
    windowAround: (payload) => request(EXODUS_TIMELINE_QUERY_METHODS.windowAround, payload),
    search: (payload) => request(EXODUS_TIMELINE_QUERY_METHODS.search, payload),
    roomHistory: (payload) => request(EXODUS_TIMELINE_QUERY_METHODS.roomHistory, payload),
  };
}
