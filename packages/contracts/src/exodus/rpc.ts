import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../identity/auth.ts";
import { CommandEnvelope, CommandError, CommandReceipt, InternalFault } from "./command.ts";
import { EvidenceQueryRequest, EvidenceQueryResponse } from "./evidence.ts";
import {
  BotArchiveImpact,
  BotArchiveImpactRequest,
  BotDeletionJobQueryRequest,
  BotDeletionJobQueryResponse,
  LifecycleArchiveImpactError,
} from "./lifecycle/lifecycle.ts";
import { DeepLinkResolution, MilestoneDeepLinkOpenRequest } from "./notifications.ts";
import {
  ObservationProjectionSnapshot,
  ObservationProjectionUpdate,
  ObservationSnapshotRequest,
  ObservationSubscribeRequest,
} from "./observation/observation.ts";
import {
  PersonaCurrentQueryRequest,
  PersonaCurrentQueryResponse,
  PersonaHistoryQueryRequest,
  PersonaHistoryQueryResponse,
  PersonaIntegrityError,
} from "./persona.ts";
import { DomainProjectionStreamItem, DomainProjectionSubscribeRequest } from "./projection.ts";
import {
  RichContentListRequest,
  RichContentListResponse,
  RichContentReplayRequest,
  RichContentReplayResponse,
} from "./rich-content/actions.ts";
import {
  TimelineQueryError,
  TimelineRulerRequest,
  TimelineRulerResponse,
  TimelineSearchRequest,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
} from "./timeline/timeline.ts";
import { AttributedUsageQueryRequest, AttributedUsageQueryResponse } from "./usage.ts";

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

export const EXODUS_RICH_CONTENT_QUERY_METHODS = {
  list: "exodus.richContent.list",
  replay: "exodus.richContent.replay",
} as const;

export const EXODUS_OBSERVATION_QUERY_METHODS = {
  snapshot: "exodus.observation.snapshot",
  subscribe: "exodus.observation.subscribe",
} as const;

export const EXODUS_USAGE_QUERY_METHODS = {
  query: "exodus.usage.query",
} as const;

export const EXODUS_LIFECYCLE_QUERY_METHODS = {
  archiveImpact: "exodus.lifecycle.archiveImpact",
  deletionJob: "exodus.lifecycle.deletionJob",
} as const;

export const EXODUS_MILESTONE_DEEP_LINK_METHODS = {
  open: "exodus.milestoneDeepLink.open",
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

const ExodusReadFaultError = Schema.Union([InternalFault, EnvironmentAuthorizationError]);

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

export const ExodusQueryRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_RICH_CONTENT_QUERY_METHODS.list, {
    payload: RichContentListRequest,
    success: RichContentListResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_RICH_CONTENT_QUERY_METHODS.replay, {
    payload: RichContentReplayRequest,
    success: RichContentReplayResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.snapshot, {
    payload: ObservationSnapshotRequest,
    success: ObservationProjectionSnapshot,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.subscribe, {
    payload: ObservationSubscribeRequest,
    success: ObservationProjectionUpdate,
    error: ExodusReadFaultError,
    stream: true,
  }),
  Rpc.make(EXODUS_USAGE_QUERY_METHODS.query, {
    payload: AttributedUsageQueryRequest,
    success: AttributedUsageQueryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact, {
    payload: BotArchiveImpactRequest,
    success: BotArchiveImpact,
    error: Schema.Union([LifecycleArchiveImpactError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob, {
    payload: BotDeletionJobQueryRequest,
    success: BotDeletionJobQueryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_MILESTONE_DEEP_LINK_METHODS.open, {
    payload: MilestoneDeepLinkOpenRequest,
    success: DeepLinkResolution,
    error: ExodusReadFaultError,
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
    error: ExodusReadFaultError,
    stream: true,
  }),
  Rpc.make(EXODUS_WS_METHODS.queryEvidence, {
    payload: EvidenceQueryRequest,
    success: EvidenceQueryResponse,
    error: ExodusReadFaultError,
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
)
  .merge(ExodusTimelineRpcGroup)
  .merge(ExodusQueryRpcGroup);
