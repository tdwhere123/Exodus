import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  emptyDomainProjectionState,
  grantKey,
  roomMemberKey,
} from "@exodus/client-runtime/protocol/projection";
import {
  BindingId,
  BotId,
  CommandId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  MessageId,
  PositiveInt,
  ProjectGrantRequestId,
  ProjectId,
  ReceiptId,
  RequestId,
  Revision,
  RoomId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  buildAddRoomMemberPlan,
  buildChangeRoomCoordinatorPlan,
  buildCreateRoomPlan,
  buildGrantMemberProjectEnvelopes,
  buildRemoveRoomMemberPlan,
  buildRenameRoomPlan,
  buildSetRoomProjectPlan,
  buildStopRoomMemberRunPlan,
  classifyRoomCommandDispatchResult,
  filterVisibleRoomProjects,
  projectRoomCreateCandidates,
  projectRoomManagementState,
} from "~/domains/conversation/room/connected/roomManagementController";
import type { RoomProjectInput } from "~/domains/conversation/room/connected/roomManagementTypes";

const TS = "2026-11-30T00:00:00.000Z";
const ALPHA_BOT_ID = BotId.make("bot-alpha");
const BETA_BOT_ID = BotId.make("bot-beta");
const GAMMA_BOT_ID = BotId.make("bot-gamma");
const ARCHIVED_BOT_ID = BotId.make("bot-archived");
const ROOM_ID = RoomId.make("room-release");
const ROOM_CONV_ID = ConversationId.make("conv-room-release");
const PROJECT_ID = ProjectId.make("proj-app");
const SCRATCH_PROJECT_ID = ProjectId.make("proj-scratch");

function makeBotRecord(botId: BotId, name: string, lifecycle: "active" | "archived" = "active") {
  return {
    botId,
    name,
    avatar: null,
    identityColor: "var(--ex-accent)",
    defaultModel: null,
    mainConversationId: ConversationId.make(`conv-${botId}`),
    personaRevision: Revision.make(1),
    lifecycle,
    isMain: botId === ALPHA_BOT_ID,
    version: EntityVersion.make(1),
    createdAt: TS,
    updatedAt: TS,
  } as unknown as DomainProjectionState["bots"][string];
}

function makeFixtureState(options?: {
  readonly memberBotIds?: ReadonlyArray<BotId>;
  readonly coordinatorBotId?: BotId;
  readonly projectId?: ProjectId | null;
  readonly grantedBotIds?: ReadonlyArray<BotId>;
  readonly activeRunForBotId?: BotId | null;
}): DomainProjectionState {
  const base = emptyDomainProjectionState;
  const memberBotIds = options?.memberBotIds ?? [ALPHA_BOT_ID, BETA_BOT_ID];
  const coordinatorBotId = options?.coordinatorBotId ?? ALPHA_BOT_ID;

  const bots: Record<string, DomainProjectionState["bots"][string]> = {
    [ALPHA_BOT_ID]: makeBotRecord(ALPHA_BOT_ID, "Alpha"),
    [BETA_BOT_ID]: makeBotRecord(BETA_BOT_ID, "Beta"),
    [GAMMA_BOT_ID]: makeBotRecord(GAMMA_BOT_ID, "Gamma"),
    [ARCHIVED_BOT_ID]: makeBotRecord(ARCHIVED_BOT_ID, "Old Archived", "archived"),
  };

  const rooms: Record<string, DomainProjectionState["rooms"][string]> = {
    [ROOM_ID]: {
      roomId: ROOM_ID,
      conversationId: ROOM_CONV_ID,
      name: "Release Review",
      coordinatorBotId,
      projectId: options?.projectId ?? null,
      nextSeq: PositiveInt.make(3),
      revision: Revision.make(4),
      createdAt: TS,
      updatedAt: TS,
    },
  };

  const roomMembers: Record<string, DomainProjectionState["roomMembers"][string]> = {};
  for (const botId of memberBotIds) {
    roomMembers[roomMemberKey(ROOM_ID, botId)] = {
      roomId: ROOM_ID,
      botId,
      status: "active",
      revision: Revision.make(1),
      joinedAt: TS,
      removedAt: null,
      updatedAt: TS,
    };
  }

  const grants: Record<string, DomainProjectionState["grants"][string]> = {};
  for (const botId of options?.grantedBotIds ?? []) {
    grants[grantKey(botId, PROJECT_ID)] = {
      botId,
      projectId: PROJECT_ID,
      status: "active",
      revision: Revision.make(2),
      grantedAt: TS,
      revokedAt: null,
      reason: "Test grant",
      updatedAt: TS,
    } as unknown as DomainProjectionState["grants"][string];
  }

  const recipientDeliveries: Record<string, DomainProjectionState["recipientDeliveries"][string]> =
    {};
  if (options?.activeRunForBotId) {
    const deliveryId = DeliveryId.make("del-active-1");
    recipientDeliveries[deliveryId] = {
      deliveryId,
      roomId: ROOM_ID,
      messageId: MessageId.make("msg-1"),
      messageRevision: Revision.make(1),
      recipientBotId: options.activeRunForBotId,
      bindingId: BindingId.make("bind-1"),
      frozenInput: {
        bindingGeneration: PositiveInt.make(1),
        modelSelection: { provider: "pi", model: "pi-default", effort: null },
        sources: [],
      },
      commandId: CommandId.make("cmd-1"),
      status: "native_accepted",
      nativeAcceptance: {
        threadId: ThreadId.make("thread-beta"),
        runId: RunId.make("run-active-beta"),
      },
    } as unknown as DomainProjectionState["recipientDeliveries"][string];
  }

  return {
    ...base,
    bots,
    rooms,
    roomMembers,
    grants,
    recipientDeliveries,
    projectGrantRequests: {
      [ProjectGrantRequestId.make("pgr-beta")]: {
        requestId: ProjectGrantRequestId.make("pgr-beta"),
        targetKind: "worker_dispatch",
        botId: BETA_BOT_ID,
        projectId: PROJECT_ID,
        conversationId: ROOM_CONV_ID,
        status: "pending",
        createdAt: TS,
        updatedAt: TS,
      } as unknown as DomainProjectionState["projectGrantRequests"][string],
    },
  };
}

function makeProjectsFixture(): ReadonlyArray<RoomProjectInput> {
  return [
    {
      id: PROJECT_ID,
      title: "Exodus App",
      workspaceRoot: "/tmp/exodus-app",
      archivedAt: null,
    },
    {
      id: SCRATCH_PROJECT_ID,
      title: "Scratch Workspace",
      workspaceRoot: "/tmp/scratch",
      archivedAt: null,
      isScratch: true,
    },
  ];
}

describe("roomManagementController", () => {
  it("excludes internal scratch projects from Room create and mount choices", () => {
    const state = makeFixtureState();
    const projects = makeProjectsFixture();

    const visible = filterVisibleRoomProjects(projects);
    expect(visible.map((p) => p.id)).toEqual([PROJECT_ID]);

    const candidates = projectRoomCreateCandidates(state, projects);
    expect(candidates.projectOptions.map((p) => p.id)).toEqual([PROJECT_ID]);
    expect(candidates.activeBots.map((b) => b.botId)).toEqual([
      ALPHA_BOT_ID,
      BETA_BOT_ID,
      GAMMA_BOT_ID,
    ]);

    const createScratchPlan = buildCreateRoomPlan(state, projects, {
      requestId: "req-create-scratch",
      name: "Room With Scratch",
      memberBotIds: [ALPHA_BOT_ID],
      coordinatorBotId: ALPHA_BOT_ID,
      projectId: SCRATCH_PROJECT_ID,
    });
    expect(createScratchPlan).toMatchObject({
      kind: "invalid",
      reason: "scratch_project_forbidden",
    });

    const mountScratchPlan = buildSetRoomProjectPlan(state, state.rooms[ROOM_ID]!, projects, {
      requestId: "req-mount-scratch",
      projectId: SCRATCH_PROJECT_ID,
    });
    expect(mountScratchPlan).toMatchObject({
      kind: "invalid",
      reason: "scratch_project_forbidden",
    });
  });

  it("blocks removing Coordinator unless an eligible successor is chosen and always warns of run interruption", () => {
    const state = makeFixtureState({ activeRunForBotId: ALPHA_BOT_ID });
    const room = state.rooms[ROOM_ID]!;
    const projects = makeProjectsFixture();

    const blockedPlan = buildRemoveRoomMemberPlan(state, room, {
      requestId: "req-remove-coord-missing",
      botId: ALPHA_BOT_ID,
      projects,
    });
    expect(blockedPlan.kind).toBe("successorRequired");
    if (blockedPlan.kind === "successorRequired") {
      expect(blockedPlan.eligibleSuccessors.map((member) => member.botId)).toEqual([BETA_BOT_ID]);
      expect(blockedPlan.warning.willInterruptActiveRuns).toBe(true);
      expect(blockedPlan.warning.hasDetectedActiveRuns).toBe(true);
    }

    const readyPlan = buildRemoveRoomMemberPlan(state, room, {
      requestId: "req-remove-coord-ok",
      botId: ALPHA_BOT_ID,
      successorCoordinatorBotId: BETA_BOT_ID,
      projects,
    });
    expect(readyPlan.kind).toBe("ready");
    if (readyPlan.kind === "ready") {
      expect(readyPlan.envelope.command).toBe("room.removeMember");
      expect(readyPlan.envelope.payload.expectedRevision).toBe(Revision.make(4));
      expect(readyPlan.envelope.payload.successorCoordinatorBotId).toBe(BETA_BOT_ID);
      expect("expectedVersion" in readyPlan.envelope).toBe(false);
      expect(readyPlan.warning.willInterruptActiveRuns).toBe(true);
    }
  });

  it("blocks removing the sole remaining Room member and detects member stop targets", () => {
    const soloState = makeFixtureState({
      memberBotIds: [ALPHA_BOT_ID],
      activeRunForBotId: ALPHA_BOT_ID,
    });
    const soloRemovePlan = buildRemoveRoomMemberPlan(soloState, soloState.rooms[ROOM_ID]!, {
      requestId: "req-solo-remove",
      botId: ALPHA_BOT_ID,
    });
    expect(soloRemovePlan).toMatchObject({
      kind: "unavailable",
      reason: "last_member",
    });

    const projected = projectRoomManagementState(soloState, ROOM_ID, makeProjectsFixture());
    expect(projected).not.toBeNull();
    const stopPlan = buildStopRoomMemberRunPlan(projected!, {
      requestId: "req-stop",
      botId: ALPHA_BOT_ID,
    });
    expect(stopPlan.kind).toBe("ready");
    if (stopPlan.kind === "ready") {
      expect(stopPlan.envelope.command).toBe("room.stopMemberRun");
      expect(stopPlan.envelope.payload.runId).toBe(RunId.make("run-active-beta"));
    }
  });

  it("surfaces project grant blocker when any Room member lacks grant instead of faking local mount", () => {
    const missingGrantState = makeFixtureState({ grantedBotIds: [ALPHA_BOT_ID] });
    const projects = makeProjectsFixture();
    const room = missingGrantState.rooms[ROOM_ID]!;

    const blocked = buildSetRoomProjectPlan(missingGrantState, room, projects, {
      requestId: "req-mount-blocked",
      projectId: PROJECT_ID,
    });
    expect(blocked.kind).toBe("grantRequired");
    if (blocked.kind === "grantRequired") {
      expect(blocked.missingMembers.map((m) => m.botId)).toEqual([BETA_BOT_ID]);
      expect(blocked.missingMembers[0]?.pendingRequestId).toBe(
        ProjectGrantRequestId.make("pgr-beta"),
      );

      let counter = 0;
      const grantEnvelopes = buildGrantMemberProjectEnvelopes(missingGrantState, {
        blocker: blocked,
        nextRequestId: () => `grant-req-${++counter}`,
      });
      expect(grantEnvelopes).toHaveLength(1);
      expect(grantEnvelopes[0]?.command).toBe("bot.project.grant");
      expect(grantEnvelopes[0]?.expectedVersion).toBeNull();
    }

    const grantedState = makeFixtureState({ grantedBotIds: [ALPHA_BOT_ID, BETA_BOT_ID] });
    const ready = buildSetRoomProjectPlan(grantedState, grantedState.rooms[ROOM_ID]!, projects, {
      requestId: "req-mount-ready",
      projectId: PROJECT_ID,
    });
    expect(ready.kind).toBe("ready");
    if (ready.kind === "ready") {
      expect(ready.envelope.command).toBe("room.setProject");
      expect(ready.envelope.payload.projectId).toBe(PROJECT_ID);
      expect(ready.envelope.payload.expectedRevision).toBe(Revision.make(4));
    }
  });

  it("builds exact rename, addMember, and changeCoordinator envelopes and forbids clearing Coordinator", () => {
    const state = makeFixtureState();
    const room = state.rooms[ROOM_ID]!;

    const renamePlan = buildRenameRoomPlan(room, {
      requestId: "req-rename",
      name: "Architecture Review",
    });
    expect(renamePlan.kind).toBe("ready");
    if (renamePlan.kind === "ready") {
      expect(renamePlan.envelope.payload.expectedRevision).toBe(Revision.make(4));
      expect(renamePlan.envelope.payload.name).toBe("Architecture Review");
    }

    const addPlan = buildAddRoomMemberPlan(state, room, {
      requestId: "req-add",
      botId: GAMMA_BOT_ID,
    });
    expect(addPlan.kind).toBe("ready");
    if (addPlan.kind === "ready") {
      expect(addPlan.envelope.payload.botId).toBe(GAMMA_BOT_ID);
      expect(addPlan.envelope.payload.expectedRevision).toBe(Revision.make(4));
    }

    const clearCoordPlan = buildChangeRoomCoordinatorPlan(state, room, {
      requestId: "req-clear",
      coordinatorBotId: null,
    });
    expect(clearCoordPlan).toMatchObject({
      kind: "invalid",
      reason: "coordinator_required",
    });

    const changeCoordPlan = buildChangeRoomCoordinatorPlan(state, room, {
      requestId: "req-coord",
      coordinatorBotId: BETA_BOT_ID,
    });
    expect(changeCoordPlan.kind).toBe("ready");
    if (changeCoordPlan.kind === "ready") {
      expect(changeCoordPlan.envelope.payload.coordinatorBotId).toBe(BETA_BOT_ID);
      expect(changeCoordPlan.envelope.payload.expectedRevision).toBe(Revision.make(4));
    }
  });

  it("classifies native receipts without optimistic finality", () => {
    const accepted = classifyRoomCommandDispatchResult({
      _tag: "Success",
      value: {
        requestId: RequestId.make("req-1"),
        receiptId: ReceiptId.make("rec-1"),
        command: "room.create",
        outcome: { kind: "success", value: {} },
        createdAt: TS,
      },
    });
    expect(accepted.kind).toBe("accepted");

    const conflict = classifyRoomCommandDispatchResult({
      requestId: RequestId.make("req-2"),
      receiptId: ReceiptId.make("rec-2"),
      command: "room.rename",
      outcome: {
        kind: "error",
        error: { _tag: "version_conflict", detail: "stale revision" },
      },
      createdAt: TS,
    });
    expect(conflict).toMatchObject({
      kind: "error",
      reason: "version_conflict",
    });

    const unknown = classifyRoomCommandDispatchResult(undefined);
    expect(unknown).toMatchObject({
      kind: "error",
      reason: "unknown_outcome",
    });
  });
});
