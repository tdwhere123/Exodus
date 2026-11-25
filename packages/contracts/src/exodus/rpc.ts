import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../identity/auth.ts";
import { CommandEnvelope, CommandError, CommandReceipt, InternalFault } from "./command.ts";
import { EvidenceQueryRequest, EvidenceQueryResponse } from "./evidence.ts";
import {
  PersonaCurrentQueryRequest,
  PersonaCurrentQueryResponse,
  PersonaHistoryQueryRequest,
  PersonaHistoryQueryResponse,
  PersonaIntegrityError,
} from "./persona.ts";
import { DomainProjectionStreamItem, DomainProjectionSubscribeRequest } from "./projection.ts";
import {
  TimelineQueryError,
  TimelineRulerRequest,
  TimelineRulerResponse,
  TimelineSearchRequest,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
} from "./timeline/timeline.ts";

export const EXODUS_WS_METHODS = {
  dispatchCommand: "exodus.command.dispatch",
  subscribeProjection: "exodus.projection.subscribe",
  queryEvidence: "exodus.evidence.query",
} as const;

export const EXODUS_PERSONA_QUERY_METHODS = {
  current: "exodus.persona.current",
  history: "exodus.persona.history",
} as const;

export const EXODUS_TIMELINE_QUERY_METHODS = {
  ruler: "exodus.timeline.ruler",
  windowAround: "exodus.timeline.windowAround",
  search: "exodus.timeline.search",
} as const;

const PersonaQueryError = Schema.Union([
  InternalFault,
  PersonaIntegrityError,
  EnvironmentAuthorizationError,
]);

const TimelineQueryRpcError = Schema.Union([
  InternalFault,
  TimelineQueryError,
  EnvironmentAuthorizationError,
]);

export const ExodusTimelineRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.ruler, {
    payload: TimelineRulerRequest,
    success: TimelineRulerResponse,
    error: TimelineQueryRpcError,
  }),
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.windowAround, {
    payload: TimelineWindowAroundRequest,
    success: TimelineWindowAroundResponse,
    error: TimelineQueryRpcError,
  }),
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.search, {
    payload: TimelineSearchRequest,
    success: TimelineSearchResponse,
    error: TimelineQueryRpcError,
  }),
);

export const ExodusRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_WS_METHODS.dispatchCommand, {
    payload: CommandEnvelope,
    success: CommandReceipt,
    error: Schema.Union([CommandError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(EXODUS_WS_METHODS.subscribeProjection, {
    payload: DomainProjectionSubscribeRequest,
    success: DomainProjectionStreamItem,
    error: Schema.Union([InternalFault, EnvironmentAuthorizationError]),
    stream: true,
  }),
  Rpc.make(EXODUS_WS_METHODS.queryEvidence, {
    payload: EvidenceQueryRequest,
    success: EvidenceQueryResponse,
    error: Schema.Union([InternalFault, EnvironmentAuthorizationError]),
  }),
  Rpc.make(EXODUS_PERSONA_QUERY_METHODS.current, {
    payload: PersonaCurrentQueryRequest,
    success: PersonaCurrentQueryResponse,
    error: PersonaQueryError,
  }),
  Rpc.make(EXODUS_PERSONA_QUERY_METHODS.history, {
    payload: PersonaHistoryQueryRequest,
    success: PersonaHistoryQueryResponse,
    error: PersonaQueryError,
  }),
).merge(ExodusTimelineRpcGroup);
