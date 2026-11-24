import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../auth.ts";
import { CommandEnvelope, CommandError, CommandReceipt, InternalFault } from "./command.ts";
import { EvidenceQueryRequest, EvidenceQueryResponse } from "./evidence.ts";
import {
  PersonaCurrentQueryRequest,
  PersonaCurrentQueryResponse,
  PersonaHistoryQueryRequest,
  PersonaHistoryQueryResponse,
} from "./persona.ts";
import { DomainProjectionStreamItem, DomainProjectionSubscribeRequest } from "./projection.ts";

export const EXODUS_WS_METHODS = {
  dispatchCommand: "exodus.command.dispatch",
  subscribeProjection: "exodus.projection.subscribe",
  queryEvidence: "exodus.evidence.query",
} as const;

export const EXODUS_PERSONA_QUERY_METHODS = {
  current: "exodus.persona.current",
  history: "exodus.persona.history",
} as const;

export const PersonaCurrentQuery = {
  method: EXODUS_PERSONA_QUERY_METHODS.current,
  request: PersonaCurrentQueryRequest,
  success: PersonaCurrentQueryResponse,
  error: Schema.Union([InternalFault, EnvironmentAuthorizationError]),
} as const;

export const PersonaHistoryQuery = {
  method: EXODUS_PERSONA_QUERY_METHODS.history,
  request: PersonaHistoryQueryRequest,
  success: PersonaHistoryQueryResponse,
  error: Schema.Union([InternalFault, EnvironmentAuthorizationError]),
} as const;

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
    error: Schema.Union([InternalFault, EnvironmentAuthorizationError]),
  }),
  Rpc.make(EXODUS_PERSONA_QUERY_METHODS.history, {
    payload: PersonaHistoryQueryRequest,
    success: PersonaHistoryQueryResponse,
    error: Schema.Union([InternalFault, EnvironmentAuthorizationError]),
  }),
);
