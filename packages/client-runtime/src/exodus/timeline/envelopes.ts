import type { EnvironmentAuthorizationError, TurnItemId } from "@exodus/contracts";
import {
  type AnchorId,
  type BindingId,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  type ConversationId,
  type EntityVersion,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_WS_METHODS,
  type InternalFault,
  type TimelineQueryError,
  type TimelineRulerRequest,
  type TimelineRulerResponse,
  type TimelineSearchRequest,
  type TimelineSearchResponse,
  type TimelineWindowAroundRequest,
  type TimelineWindowAroundResponse,
  type TimelineWindowCursor,
} from "@exodus/contracts/exodus";
import type * as Effect from "effect/Effect";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

export function createChapterDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:chapters",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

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
    expectedVersion: null,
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
    expectedVersion: input.expectedVersion,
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
    expectedVersion: input.expectedVersion,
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
  readonly anchorId: AnchorId;
  readonly beforeCount?: number;
  readonly afterCount?: number;
}): TimelineWindowAroundRequest => ({
  conversationId: input.conversationId,
  anchorId: input.anchorId,
  ...(input.beforeCount === undefined ? {} : { beforeCount: input.beforeCount }),
  ...(input.afterCount === undefined ? {} : { afterCount: input.afterCount }),
});

export const makeTimelineWindowAroundTurnItemRequest = (input: {
  readonly conversationId: ConversationId;
  readonly bindingId: BindingId;
  readonly turnItemId: TurnItemId;
  readonly beforeCount?: number;
  readonly afterCount?: number;
}): TimelineWindowAroundRequest => ({
  conversationId: input.conversationId,
  bindingId: input.bindingId,
  turnItemId: input.turnItemId,
  ...(input.beforeCount === undefined ? {} : { beforeCount: input.beforeCount }),
  ...(input.afterCount === undefined ? {} : { afterCount: input.afterCount }),
});

export const makeTimelineWindowPageRequest = (input: {
  readonly conversationId: ConversationId;
  readonly cursor: TimelineWindowCursor;
  readonly direction: "older" | "newer";
  readonly limit?: number;
}): TimelineWindowAroundRequest => ({
  conversationId: input.conversationId,
  cursor: input.cursor,
  direction: input.direction,
  ...(input.limit === undefined ? {} : { limit: input.limit }),
});

export const makeTimelineSearchRequest = (input: {
  readonly conversationId: ConversationId;
  readonly query: string;
  readonly limit?: number;
  readonly cursor?: TimelineWindowCursor | null;
  readonly order?: "chronological" | "newest_first";
}): TimelineSearchRequest => ({
  conversationId: input.conversationId,
  query: input.query,
  ...(input.limit === undefined ? {} : { limit: input.limit }),
  ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
  ...(input.order === undefined ? {} : { order: input.order }),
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
}

export function createTimelineQueryInvoker<E = TimelineQueryRpcFailure>(
  request: <Req, Res>(method: string, payload: Req) => Effect.Effect<Res, E>,
): TimelineQueryTransport<E> {
  return {
    ruler: (payload) => request(EXODUS_TIMELINE_QUERY_METHODS.ruler, payload),
    windowAround: (payload) => request(EXODUS_TIMELINE_QUERY_METHODS.windowAround, payload),
    search: (payload) => request(EXODUS_TIMELINE_QUERY_METHODS.search, payload),
  };
}
