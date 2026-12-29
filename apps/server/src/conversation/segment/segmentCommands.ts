import {
  ThreadId,
  BindingId,
  type ProjectId,
  type PositiveInt,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope, CommandResultFor } from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import {
  RestartSummaryConfirmationCardL1,
  SegmentCommand,
  SegmentSwitchProjectCommand,
  toMainBindingView,
  type HandoffId,
  type HandoffReason,
  type SegmentSwitchAction,
  type SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import { identifyProjectRoot } from "../../platform/filesystem/projectDirectory.ts";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readStoredGrant } from "../../access/project-grants/ProjectGrants.ts";
import {
  cancelPendingMainSwitchRequestsInTx,
  createProjectGrantRequestInTx,
  type PendingMainProjectSwitchPayload,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { recordProjectSwitchAnchorInTx } from "../chapter/chapterService.ts";
import { hasUnsafeHandoffReplay, persistHandoffIntentInTx } from "../handoff/handoffEvidence.ts";
import { selectSegmentHandoffInTx } from "../handoff/handoffService.ts";
import {
  assertMainMatterInTx,
  hasActiveProjectGrantInTx,
  insertMainBindingInTx,
  invalidateMainReplayInTx,
  type MainBindingRow,
  nextMainGenerationInTx,
  readCurrentMainBindingInTx,
  readMainConversationInTx,
  readMainSegmentInTx,
  switchMainPointerInTx,
} from "../main/mainStore.ts";
import { hasRestartConfirmationInTx, readSegmentProjectInTx } from "./segmentStore.ts";
import {
  canonicalLocalWorkLocation,
  readWorkLocationPolicyInTx,
} from "../../workspace/location/workLocationPolicy.ts";

const invalid = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const internalFault = { _tag: "internal_fault" } as const;
const decodeSegment = Schema.decodeUnknownEffect(SegmentCommand);

function toSegmentWrite<Value>(value: Value, changes: ReadonlyArray<DomainProjectionChange> = []) {
  return { value, changes, effects: [] as const };
}

const inspectDecodedSegmentCommand = Effect.fn("SegmentCommands.inspectDecoded")(function* (
  command: SegmentCommand,
) {
  const { botId } = command.payload;
  const bot = yield* readBotById(botId);
  const conversation = yield* readMainConversationInTx(botId);
  if (bot?.lifecycle !== "active" || bot.deletionBarrierAt !== null || conversation === undefined)
    return yield* Effect.fail(invalid);
  const { conversationId } = conversation;
  const current = yield* readCurrentMainBindingInTx(conversationId);
  const actualVersion = current?.pointerVersion ?? null;
  if (command.expectedVersion !== actualVersion) {
    if (command.expectedVersion === null || actualVersion === null)
      return yield* Effect.fail(invalid);
    return yield* Effect.fail({
      _tag: "version_conflict",
      expectedVersion: command.expectedVersion,
      actualVersion: actualVersion as typeof PositiveInt.Type,
    } as const);
  }
  const projectCommand =
    command.command === "segment.switchProject" || command.command === "segment.openNew"
      ? command
      : undefined;
  const restored =
    command.command === "segment.restore"
      ? yield* readMainSegmentInTx(conversationId, botId, command.payload)
      : undefined;
  if (command.command === "segment.restore" && restored === undefined)
    return yield* Effect.fail(invalid);
  if (projectCommand === undefined && restored === undefined && current === undefined) {
    return yield* Effect.fail(invalid);
  }
  const projectId =
    projectCommand !== undefined
      ? projectCommand.payload.projectId
      : restored !== undefined
        ? restored.projectId
        : current!.projectId;
  const selectedMatter =
    command.command === "segment.switchProject" ? command.payload.matterId : undefined;
  const explicitMatter = selectedMatter !== undefined;
  const matterId = explicitMatter ? selectedMatter : (current?.matterId ?? null);
  if (
    (explicitMatter && projectId !== (current?.projectId ?? null)) ||
    (restored !== undefined && restored.matterId !== matterId)
  )
    return yield* Effect.fail(invalid);
  if (
    (explicitMatter && current !== undefined && current.environmentId !== "local") ||
    (restored !== undefined && restored.environmentId !== "local")
  )
    return yield* Effect.fail(unavailable);
  yield* assertMainMatterInTx(matterId);
  const grant = projectId === null || (yield* hasActiveProjectGrantInTx(botId, projectId));
  // Selecting a matter never requests a new project grant or changes the work location.
  if (explicitMatter && !grant) return yield* Effect.fail({ _tag: "permission_denied" } as const);
  const requiresProjectMetadata =
    projectId !== null && (grant || command.command === SegmentSwitchProjectCommand);
  const project = requiresProjectMetadata ? yield* readSegmentProjectInTx(projectId) : undefined;
  if (requiresProjectMetadata && project === undefined) return yield* Effect.fail(unavailable);
  const targetCwd =
    explicitMatter
      ? current?.cwd
      : project?.cwd ??
        (current?.projectId === projectId && current.environmentId === "local"
          ? current.cwd
          : undefined);
  const candidate =
    restored ??
    (command.command === "segment.switchProject" && command.payload.createNew !== true && grant
      ? yield* readMainSegmentInTx(conversationId, botId, {
          projectId,
          matterId,
          ...(targetCwd === undefined ? {} : { cwd: targetCwd }),
        })
      : undefined);
  if (restored !== undefined && project !== undefined && restored.cwd !== project.cwd)
    return yield* Effect.fail(invalid);
  const unsafe =
    candidate !== undefined && (yield* hasUnsafeHandoffReplay(candidate.bindingId))
      ? candidate
      : undefined;
  const existing = unsafe === undefined ? candidate : undefined;
  const cwd = existing?.cwd ?? targetCwd;
  if (explicitMatter && current !== undefined && cwd !== current.cwd)
    return yield* Effect.fail(invalid);
  const locationPolicy = yield* readWorkLocationPolicyInTx(conversationId);
  if (locationPolicy.locked === 1) {
    // Refuse before scratch provisioning or opening a replacement thread. The pointer write
    // repeats this check in its transaction, closing races with another window locking it.
    if (
      cwd === undefined ||
      locationPolicy.environmentId !== "local" ||
      (yield* canonicalLocalWorkLocation(cwd)) !== locationPolicy.canonicalCwd
    )
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  return {
    command,
    current,
    conversationId,
    botId,
    projectId,
    matterId,
    cwd,
    grant,
    project,
    existing,
    unsafe,
  };
});

export const inspectSegmentCommand = Effect.fn("SegmentCommands.inspect")(function* (
  envelope: CommandEnvelope<SegmentCommand["command"]>,
  principal?: VerifiedHumanPrincipal,
) {
  const command = yield* decodeSegment(envelope).pipe(Effect.mapError(() => invalid));
  if (
    command.command === "segment.switchProject" &&
    command.payload.matterId !== undefined &&
    !isVerifiedHumanOperatePrincipal(principal)
  )
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  return yield* inspectDecodedSegmentCommand(command);
});

type SegmentDecision = Effect.Success<ReturnType<typeof inspectSegmentCommand>>;

export interface SegmentWorkspace {
  readonly projectId: ProjectId | null;
  readonly cwd: string;
  readonly threadId: ThreadId;
}

export const freshSegmentThreadId = () => ThreadId.make(`thread-${uuidV4Unsafe()}`);

type RestartInspection = SegmentDecision & {
  readonly current: NonNullable<SegmentDecision["current"]>;
};

const summarizeRestart = Effect.fn("SegmentCommands.summarizeRestart")(function* (
  { current, botId, conversationId, projectId }: RestartInspection,
  authorization: SourceAuthorization["Service"],
) {
  const selected = yield* selectSegmentHandoffInTx({
    caller: current,
    source: current,
    authorization,
    includeRecent: true,
  });
  return {
    kind: "restart_summary_confirmation",
    conversationId,
    botId,
    sourceBindingId: current.bindingId,
    sourceThreadId: current.threadId,
    projectId,
    compactionId: selected.compaction?.compactionId ?? null,
    compactionSummaryPreview: selected.compaction?.summaryText.slice(0, 2_000) ?? null,
    constituentSources: selected.plan.constituentSources,
    recentTurnCount: selected.recentTurnCount,
    explicitSources: [],
    hasBlockedSources: selected.summaryDroppedReason !== null || selected.excluded.length > 0,
    blockedReason: selected.summaryDroppedReason ?? selected.excluded[0]?.reason ?? null,
    defaultMode: "clean",
  } satisfies RestartSummaryConfirmationCardL1;
});

function switched(input: {
  readonly target: MainBindingRow;
  readonly previous: MainBindingRow | undefined;
  readonly pointerVersion: MainBindingRow["version"];
  readonly action: SegmentSwitchAction;
  readonly handoffId: HandoffId | null;
}): SegmentSwitchSuccess {
  const { target, previous, pointerVersion, action, handoffId } = input;
  return {
    kind: "switched",
    botId: target.botId,
    conversationId: target.conversationId,
    binding: toMainBindingView({ ...target, version: pointerVersion }),
    previousBindingId: previous?.bindingId ?? null,
    action,
    handoffPrepared: handoffId !== null,
    handoffId,
  };
}

const segmentHandoff = Effect.fn("SegmentCommands.prepareHandoff")(function* (
  decision: SegmentDecision,
  target: MainBindingRow,
  authorization: SourceAuthorization["Service"],
  now: string,
) {
  const { command, current, existing, conversationId } = decision;
  if (current === undefined || current.matterId !== target.matterId) return null;
  const confirmation =
    command.command === "segment.confirmRestartSummary" ? command.payload : undefined;
  const switching =
    command.command === "segment.switchProject" || command.command === "segment.restore";
  if (confirmation === undefined && !switching) return null;
  const reason: HandoffReason =
    confirmation === undefined ? "project_switch_resume" : "restart_with_summary";
  const selection = yield* selectSegmentHandoffInTx({
    caller: target,
    source: current,
    authorization,
    includeRecent: confirmation?.includeRecentHistory ?? true,
    ...(switching && existing !== undefined ? { after: existing.updatedAt } : {}),
    ...(confirmation === undefined
      ? {}
      : {
          compactionId: confirmation.compactionId,
          ...(confirmation.explicitSources === undefined
            ? {}
            : { explicitSources: confirmation.explicitSources }),
        }),
  });
  return yield* persistHandoffIntentInTx({
    targetBindingId: target.bindingId,
    sourceBindingId: selection.compaction?.bindingId ?? current.bindingId,
    conversationId,
    reason,
    now,
    selection,
  });
});

const advanceSegment = Effect.fn("SegmentCommands.advance")(function* (
  decision: SegmentDecision,
  workspace: SegmentWorkspace | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  const {
    command,
    current,
    conversationId,
    botId,
    projectId,
    matterId,
    cwd,
    project,
    existing,
    unsafe,
  } = decision;
  if (existing !== undefined && existing.bindingId === current?.bindingId) {
    return toSegmentWrite(
      switched({
        target: current,
        previous: current,
        pointerVersion: current.pointerVersion,
        action: "already_current",
        handoffId: null,
      }),
    );
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const changes: DomainProjectionChange[] = [];
  let target = existing;
  if (target === undefined) {
    if (
      workspace === undefined ||
      workspace.projectId !== projectId ||
      (cwd !== undefined && workspace.cwd !== cwd) ||
      workspace.threadId === unsafe?.threadId
    )
      return yield* Effect.fail(unavailable);
    if (unsafe !== undefined) changes.push(yield* invalidateMainReplayInTx(unsafe, now));
    const inserted = yield* insertMainBindingInTx({
      bindingId: BindingId.make(`bot-main-${uuidV4Unsafe()}`),
      generation: yield* nextMainGenerationInTx(conversationId),
      conversationId,
      botId,
      projectId,
      matterId,
      threadId: workspace.threadId,
      cwd: workspace.cwd,
      now,
    });
    changes.push(...inserted.changes);
    target = inserted.binding;
  } else if (workspace?.cwd !== target.cwd) {
    return yield* Effect.fail(unavailable);
  }
  const pointer = yield* switchMainPointerInTx(target, current, now);
  changes.push(pointer);
  const superseded = yield* cancelPendingMainSwitchRequestsInTx(
    conversationId,
    "Main segment switched before project grant approval",
    now,
  ).pipe(Effect.mapError(() => internalFault));
  changes.push(...superseded.changes);
  const needsHandoff =
    current !== undefined &&
    current.matterId === target.matterId &&
    (command.command === "segment.confirmRestartSummary" ||
      command.command === "segment.switchProject" ||
      command.command === "segment.restore");
  if (needsHandoff && authorization === undefined) return yield* Effect.fail(unavailable);
  const handoffId =
    needsHandoff && authorization !== undefined
      ? yield* segmentHandoff(decision, target, authorization, now).pipe(
          Effect.mapError(() => internalFault),
        )
      : null;
  if (
    (command.command === "segment.switchProject" ||
      command.command === "segment.openNew" ||
      command.command === "segment.restore") &&
    (current === undefined || projectId !== current.projectId)
  ) {
    const anchor = yield* recordProjectSwitchAnchorInTx(sql, {
      conversationId,
      bindingId: target.bindingId,
      projectId,
      previousProjectId: current?.projectId ?? null,
      ...(project === undefined ? {} : { projectName: project.name }),
      anchoredAt: now,
      pointerTransition: true,
      ...(handoffId === null ? {} : { handoffId }),
    }).pipe(Effect.mapError(() => internalFault));
    changes.push(...anchor.changes);
  }
  const action =
    command.command === "segment.restart" || command.command === "segment.confirmRestartSummary"
      ? "restarted"
      : existing === undefined
        ? "created"
        : command.command === "segment.restore"
          ? "restored"
          : "resumed";
  return toSegmentWrite(
    switched({
      target,
      previous: current,
      pointerVersion: pointer.entity.value.version,
      action,
      handoffId,
    }),
    changes,
  );
});

export const writeSegmentCommandInTx = Effect.fn("SegmentCommands.write")(function* <
  K extends SegmentCommand["command"],
>(
  envelope: CommandEnvelope<K>,
  workspace: SegmentWorkspace | undefined,
  authorization: SourceAuthorization["Service"] | undefined,
  fileSystem: FileSystem.FileSystem | undefined,
  principal?: VerifiedHumanPrincipal,
) {
  const decision = yield* inspectSegmentCommand(envelope, principal);
  const { command, current, conversationId, botId, projectId, grant } = decision;
  if (!grant && projectId !== null) {
    if (command.command === SegmentSwitchProjectCommand) {
      if (decision.project === undefined) return yield* Effect.fail(unavailable);
      const root = yield* identifyProjectRoot(decision.project.cwd, fileSystem);
      const priorGrant = yield* readStoredGrant(botId, projectId);
      const created = yield* createProjectGrantRequestInTx({
        targetKind: "main_project_switch",
        botId,
        projectId,
        conversationId,
        workItemId: null,
        pendingPayload: {
          kind: "main_project_switch",
          botId,
          conversationId,
          projectId,
          target: { ...root, grantRevision: priorGrant?.revision ?? null },
          ...(command.payload.createNew === undefined
            ? {}
            : { createNew: command.payload.createNew }),
          expectedBindingId: current?.bindingId ?? null,
          expectedVersion: current?.pointerVersion ?? null,
        },
      });
      return toSegmentWrite(
        {
          kind: "project_grant_pending" as const,
          request: created.request,
          currentBindingId: current?.bindingId ?? null,
        } satisfies CommandResultFor<K>,
        created.changes,
      );
    }
    return toSegmentWrite({
      kind: "project_grant_required" as const,
      botId,
      projectId,
      currentBindingId: current?.bindingId ?? null,
    } satisfies CommandResultFor<K>);
  }
  if (command.command === "segment.restart" && command.payload.mode === "with_summary") {
    if (current === undefined || current.status !== "valid") return yield* Effect.fail(invalid);
    if (authorization === undefined) return yield* Effect.fail(unavailable);
    const card = yield* summarizeRestart({ ...decision, current }, authorization).pipe(
      Effect.mapError(() => internalFault),
    );
    return toSegmentWrite(card as CommandResultFor<K>);
  }
  if (
    command.command === "segment.confirmRestartSummary" &&
    (current === undefined ||
      current.bindingId !== command.payload.sourceBindingId ||
      !(yield* hasRestartConfirmationInTx(
        envelope,
        botId,
        current.bindingId,
        command.payload.compactionId,
      )))
  )
    return yield* Effect.fail(invalid);
  return (yield* advanceSegment(decision, workspace, authorization)) as {
    readonly value: CommandResultFor<K>;
    readonly changes: ReadonlyArray<DomainProjectionChange>;
    readonly effects: readonly [];
  };
});

// A failed validation rolls back both the grant and the approval in CommandAdmission.
export const resumeSegmentProjectSwitchInTx = Effect.fn("SegmentCommands.resumeSwitchInTx")(
  function* (
    requestId: SegmentCommand["requestId"],
    request: ProjectGrantRequest,
    pending: PendingMainProjectSwitchPayload,
    authorization: SourceAuthorization["Service"] | undefined,
    fileSystem: FileSystem.FileSystem | undefined,
  ) {
    const { target } = pending;
    if (
      target === undefined ||
      request.targetKind !== "main_project_switch" ||
      pending.botId !== request.botId ||
      pending.projectId !== request.projectId ||
      pending.conversationId !== request.conversationId
    ) {
      return yield* Effect.fail(invalid);
    }
    const frozen = yield* readCurrentMainBindingInTx(pending.conversationId);
    if (
      (frozen?.bindingId ?? null) !== pending.expectedBindingId ||
      (frozen?.pointerVersion ?? null) !== pending.expectedVersion
    )
      return yield* Effect.fail(invalid);
    const decision = yield* inspectDecodedSegmentCommand({
      requestId,
      command: SegmentSwitchProjectCommand,
      expectedVersion: pending.expectedVersion,
      payload: {
        botId: pending.botId,
        projectId: pending.projectId,
        ...(pending.createNew === undefined ? {} : { createNew: pending.createNew }),
      },
    });
    const { project, existing, current } = decision;
    if (
      !decision.grant ||
      project === undefined ||
      decision.conversationId !== pending.conversationId ||
      (current?.bindingId ?? null) !== pending.expectedBindingId ||
      (existing !== undefined && existing.cwd !== project.cwd)
    ) {
      return yield* Effect.fail(invalid);
    }
    const root = yield* identifyProjectRoot(project.cwd, fileSystem);
    if (
      root.realPath !== target.realPath ||
      root.device !== target.device ||
      root.inode !== target.inode ||
      root.birthtime !== target.birthtime
    ) {
      return yield* Effect.fail(invalid);
    }
    const workspace = existing ?? {
      projectId: pending.projectId,
      cwd: project.cwd,
      threadId: freshSegmentThreadId(),
    };
    const result = yield* advanceSegment(decision, workspace, authorization);
    return {
      bindingId: result.value.binding.bindingId,
      changes: result.changes,
    };
  },
);
