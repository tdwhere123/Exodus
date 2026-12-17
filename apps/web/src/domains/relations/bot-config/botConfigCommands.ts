import {
  makeGrantBotProjectEnvelope,
  makeRevokeBotProjectEnvelope,
} from "@exodus/client-runtime/access";
import {
  Persona,
  makeArchiveBotEnvelope,
  makePermanentDeleteBotEnvelope,
  makeRenameBotEnvelope,
  makeRestoreBotEnvelope,
  makeResumeDeletionCleanupEnvelope,
  makeSetBotSkillEnabledEnvelope,
  makeUpdateBotAvatarEnvelope,
  makeUpdateBotDefaultModelEnvelope,
  selectActiveBots,
  selectBotArchiveImpactView,
  selectBotById,
} from "@exodus/client-runtime/bot";
import {
  makeChangeRoomCoordinatorEnvelope,
  selectActiveRoomMembers,
  selectRoomById,
  selectRooms,
} from "@exodus/client-runtime/conversation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import {
  grantKey,
  skillConfigKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { BotArchiveImpact, BotDeletionJobProgress } from "@exodus/contracts/bot";
import type { RoomChangeCoordinatorCommand } from "@exodus/contracts/conversation";
import type { SkillId } from "@exodus/contracts/execution";
import type { CommandEnvelope, CommandError } from "@exodus/contracts/protocol/command";
import {
  BotId,
  RequestId,
  Revision,
  type Bot,
  type PiModelSelection,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/host/identity/clientIds";
import type { PersonaDocumentKind } from "./botConfigTypes";

export type EnvelopeBuildResult<T extends CommandEnvelope = CommandEnvelope> =
  | { readonly ok: true; readonly envelope: T }
  | { readonly ok: false; readonly error: string };

export type LifecycleHandoverBuildResult<T extends CommandEnvelope = CommandEnvelope> =
  | {
      readonly ok: true;
      readonly coordinatorEnvelopes: ReadonlyArray<
        CommandEnvelope<typeof RoomChangeCoordinatorCommand>
      >;
      readonly lifecycleEnvelope: T;
    }
  | { readonly ok: false; readonly error: string };

export interface LifecycleHandoverInput {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly archiveImpact?: BotArchiveImpact | null;
  readonly successorMainBotId?: string | null;
  readonly roomCoordinatorSuccessors?: Readonly<Record<string, string | null | undefined>>;
  readonly createRequestId?: () => string;
}

const CMD_ERRORS: Record<CommandError["_tag"], string> = {
  version_conflict: msg("Saved state changed elsewhere. Refresh and try again."),
  target_invalidated: msg("This Bot or target state is no longer valid."),
  permission_denied: msg("Permission denied for this operation."),
  configuration_unavailable: msg("Configuration is currently unavailable."),
  request_conflict: msg("A conflicting request is already in flight."),
  unknown_outcome: msg("Outcome is unknown. Check status before retrying."),
  PersonaDocumentTooLargeError: msg("Persona document exceeds the maximum allowed size."),
  PersonaIntegrityError: msg("Persona document failed integrity verification."),
  internal_fault: msg("Server reported an internal error."),
};

const reqId = (requestId?: string): RequestId => RequestId.make(requestId ?? randomUUID());

export function parsePersonaRevision(raw: string | number | null | undefined): Revision | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n > 0 ? Revision.make(n) : null;
}

export function buildRenameBotEnvelope(input: {
  readonly bot: Pick<Bot, "botId" | "version">;
  readonly name: string;
  readonly requestId?: string;
}): EnvelopeBuildResult {
  const name = input.name.trim();
  if (!name) return { ok: false, error: m(msg("Bot name cannot be empty.")) };
  return {
    ok: true,
    envelope: makeRenameBotEnvelope({
      requestId: reqId(input.requestId),
      expectedVersion: input.bot.version,
      botId: input.bot.botId,
      name,
    }),
  };
}

export const buildUpdateAvatarEnvelope = (input: {
  readonly bot: Pick<Bot, "botId" | "version">;
  readonly avatar: string | null;
  readonly requestId?: string;
}): CommandEnvelope =>
  makeUpdateBotAvatarEnvelope({
    requestId: reqId(input.requestId),
    expectedVersion: input.bot.version,
    botId: input.bot.botId,
    avatar: input.avatar,
  });

export const buildUpdateDefaultModelEnvelope = (input: {
  readonly bot: Pick<Bot, "botId" | "version">;
  readonly defaultModel: PiModelSelection | null;
  readonly requestId?: string;
}): CommandEnvelope =>
  makeUpdateBotDefaultModelEnvelope({
    requestId: reqId(input.requestId),
    expectedVersion: input.bot.version,
    botId: input.bot.botId,
    defaultModel: input.defaultModel,
  });

export function buildToggleProjectGrantEnvelope(input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly projectId: ProjectId;
  readonly access: "read" | "work" | null;
  readonly reason?: string;
  readonly requestId?: string;
}): EnvelopeBuildResult {
  const existing = input.domainState.grants[grantKey(input.botId, input.projectId)];
  const requestId = reqId(input.requestId);
  if (input.access) {
    return {
      ok: true,
      envelope: makeGrantBotProjectEnvelope({
        access: input.access,
        requestId,
        expectedVersion: existing?.revision ?? null,
        botId: input.botId,
        projectId: input.projectId,
        reason: input.reason?.trim() || "User granted project access",
      }),
    };
  }
  if (!existing) return { ok: false, error: m(msg("Project grant was not found.")) };
  return {
    ok: true,
    envelope: makeRevokeBotProjectEnvelope({
      requestId,
      expectedVersion: existing.revision,
      botId: input.botId,
      projectId: input.projectId,
      reason: input.reason?.trim() || "User revoked project access",
    }),
  };
}

export const buildToggleSkillEnvelope = (input: {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly skillId: SkillId;
  readonly enabled: boolean;
  readonly requestId?: string;
}): CommandEnvelope =>
  makeSetBotSkillEnabledEnvelope({
    requestId: reqId(input.requestId),
    expectedVersion:
      input.domainState.skillConfigs[skillConfigKey(input.botId, input.skillId)]?.version ?? null,
    botId: input.botId,
    skillId: input.skillId,
    enabled: input.enabled,
  });

export function buildRevertPersonaEnvelope(input: {
  readonly botId: BotId;
  readonly kind: PersonaDocumentKind;
  readonly expectedRevision: string | number | null;
  readonly targetRevision?: string | number | null;
  readonly requestId?: string;
}): CommandEnvelope {
  const targetRevision = parsePersonaRevision(input.targetRevision);
  return Persona.makeRevertPersonaEnvelope({
    requestId: reqId(input.requestId),
    selector: { kind: input.kind, botId: input.botId },
    expectedRevision: parsePersonaRevision(input.expectedRevision),
    ...(targetRevision === null ? {} : { targetRevision }),
  });
}

export const buildResetPersonaEnvelope = (input: {
  readonly botId: BotId;
  readonly kind: PersonaDocumentKind;
  readonly expectedRevision: string | number | null;
  readonly requestId?: string;
}): CommandEnvelope =>
  Persona.makeResetPersonaEnvelope({
    requestId: reqId(input.requestId),
    selector: { kind: input.kind, botId: input.botId },
    expectedRevision: parsePersonaRevision(input.expectedRevision),
  });

export const buildRestoreBotEnvelope = (input: {
  readonly bot: Pick<Bot, "botId" | "version">;
  readonly requestId?: string;
}): CommandEnvelope =>
  makeRestoreBotEnvelope({
    requestId: reqId(input.requestId),
    expectedVersion: input.bot.version,
    botId: input.bot.botId,
  });

export const buildResumeDeletionCleanupEnvelope = (input: {
  readonly botId: BotId;
  readonly jobId?: BotDeletionJobProgress["job"]["jobId"] | null | undefined;
  readonly requestId?: string;
}): CommandEnvelope =>
  makeResumeDeletionCleanupEnvelope({
    requestId: reqId(input.requestId),
    botId: input.botId,
    ...(input.jobId === undefined ? {} : { jobId: input.jobId }),
  });

function buildLifecycleHandoverPlan(
  mode: "archive" | "permanentDelete",
  input: LifecycleHandoverInput,
): LifecycleHandoverBuildResult {
  const bot = selectBotById(input.domainState, input.botId);
  if (!bot) return { ok: false, error: m(msg("Bot was not found.")) };
  if (mode === "archive" && bot.lifecycle !== "active")
    return { ok: false, error: m(msg("Only active Bots can be archived.")) };
  if (mode === "permanentDelete" && (bot.lifecycle === "deleting" || bot.lifecycle === "deleted")) {
    return { ok: false, error: m(msg("Bot deletion is already in progress.")) };
  }

  const impact =
    input.archiveImpact != null ? selectBotArchiveImpactView(input.archiveImpact) : null;
  if (
    mode === "archive" &&
    impact &&
    (impact.activeWorkItemIds.length > 0 || impact.pendingRoomDeliveries.length > 0)
  ) {
    return {
      ok: false,
      error: m(
        msg("Wait for active work items and pending Room deliveries to finish before archiving."),
      ),
    };
  }

  const others = selectActiveBots(input.domainState).filter((c) => c.botId !== bot.botId);
  const needsMain = impact
    ? impact.requiresMainSuccessor
    : bot.lifecycle === "active" && bot.isMain && others.length > 0;
  const candidateMainIds = new Set<string>(
    impact ? impact.candidateSuccessorBotIds : others.map((c) => c.botId),
  );

  let successorMain: BotId | null = null;
  if (needsMain) {
    const chosen = input.successorMainBotId?.trim() || null;
    if (!chosen)
      return { ok: false, error: m(msg("Select a successor Main Bot before continuing.")) };
    if (chosen === bot.botId || !candidateMainIds.has(chosen)) {
      return {
        ok: false,
        error: m(msg("Selected Main Bot successor must be another active Bot.")),
      };
    }
    successorMain = BotId.make(chosen);
  }

  const coordRoomIds = impact
    ? impact.coordinatorRoomIds
    : selectRooms(input.domainState)
        .filter((r) => r.coordinatorBotId === bot.botId)
        .map((r) => r.roomId);
  const makeReq = input.createRequestId ?? randomUUID;
  const coordinatorEnvelopes: Array<CommandEnvelope<typeof RoomChangeCoordinatorCommand>> = [];

  for (const roomId of coordRoomIds) {
    const room = selectRoomById(input.domainState, roomId);
    if (!room) return { ok: false, error: m(msg("Coordinator Room state is unavailable.")) };
    const chosen = input.roomCoordinatorSuccessors?.[roomId]?.trim() || null;
    if (!chosen)
      return {
        ok: false,
        error: m(msg("Select a successor coordinator for {room}."), { room: room.name }),
      };
    const isMember = selectActiveRoomMembers(input.domainState, roomId).some(
      (mbr) => mbr.botId === chosen,
    );
    const candidate = selectBotById(input.domainState, BotId.make(chosen));
    if (chosen === bot.botId || !isMember || candidate?.lifecycle !== "active") {
      return {
        ok: false,
        error: m(msg("Successor coordinator for {room} must be an active member Bot."), {
          room: room.name,
        }),
      };
    }
    coordinatorEnvelopes.push(
      makeChangeRoomCoordinatorEnvelope({
        requestId: makeReq(),
        roomId: room.roomId,
        coordinatorBotId: candidate.botId,
        expectedRevision: room.revision,
      }),
    );
  }

  const payload = {
    requestId: makeReq(),
    expectedVersion: bot.version,
    botId: bot.botId,
    ...(successorMain === null ? {} : { successorMainBotId: successorMain }),
  };
  return {
    ok: true,
    coordinatorEnvelopes,
    lifecycleEnvelope:
      mode === "archive"
        ? makeArchiveBotEnvelope(payload)
        : makePermanentDeleteBotEnvelope(payload),
  };
}

export const buildArchiveWithHandoverEnvelopes = (
  input: LifecycleHandoverInput,
): LifecycleHandoverBuildResult => buildLifecycleHandoverPlan("archive", input);

export const buildPermanentDeleteWithHandoverEnvelopes = (
  input: LifecycleHandoverInput,
): LifecycleHandoverBuildResult => buildLifecycleHandoverPlan("permanentDelete", input);

export function formatCommandReceiptError(error: CommandError): string {
  if (
    error._tag === "target_invalidated" &&
    error.detail?._tag === "room_coordinator_unavailable"
  ) {
    return m(msg("Selected Room coordinator is not active."));
  }
  return m(CMD_ERRORS[error._tag]);
}

export function formatBotConfigFailureCause(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  const translated = errorDisplayMessage(squashed, m);
  if (translated) return translated;
  if (typeof squashed === "object" && squashed !== null && "_tag" in squashed) {
    if (squashed._tag === "PersonaIntegrityError")
      return m(msg("Persona document failed integrity verification."));
    if (squashed._tag === "target_invalidated")
      return m(msg("Bot lifecycle state changed. Refresh and try again."));
  }
  return m(msg("Request failed. Try again."));
}
