import type { makeGrantBotProjectEnvelope } from "@exodus/client-runtime/access";
import type { selectActiveBots } from "@exodus/client-runtime/bot";
import type {
  makeAddRoomMemberEnvelope,
  makeChangeRoomCoordinatorEnvelope,
  makeCreateRoomEnvelope,
  makeRemoveRoomMemberEnvelope,
  makeRenameRoomEnvelope,
  makeSetRoomProjectEnvelope,
  makeStopRoomMemberRunEnvelope,
  selectActiveRoomMembers,
  selectRoomById,
  selectRoomDeliveriesByMember,
} from "@exodus/client-runtime/conversation";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import type {
  BotId,
  ProjectId,
  Revision,
  RoomId,
  RunAttemptId,
  RunId,
} from "@exodus/contracts/protocol/identity";

import type { RoomMember as RoomHeaderMember } from "~/domains/conversation/room/roomTypes";
import type { RoomAvatarMember } from "~/domains/relations/avatar/RoomAvatarStack";
import type {
  RoomCompanionCardProps,
  RoomCompanionModel,
} from "~/domains/relations/companion/companionTypes";
import type { ContactIdentity } from "~/domains/relations/contacts/contactsTypes";

export type DomainRoom = NonNullable<ReturnType<typeof selectRoomById>>;
export type DomainRoomMember = ReturnType<typeof selectActiveRoomMembers>[number];
export type DomainBot = ReturnType<typeof selectActiveBots>[number];
export type DomainRoomDelivery = ReturnType<typeof selectRoomDeliveriesByMember>[number];
export type RoomCompanionMember = RoomCompanionModel["members"][number];
export type RoomCompanionAvailableBot = NonNullable<
  RoomCompanionCardProps["availableBots"]
>[number];

export type CreateRoomEnvelope = ReturnType<typeof makeCreateRoomEnvelope>;
export type RenameRoomEnvelope = ReturnType<typeof makeRenameRoomEnvelope>;
export type AddRoomMemberEnvelope = ReturnType<typeof makeAddRoomMemberEnvelope>;
export type RemoveRoomMemberEnvelope = ReturnType<typeof makeRemoveRoomMemberEnvelope>;
export type ChangeRoomCoordinatorEnvelope = ReturnType<typeof makeChangeRoomCoordinatorEnvelope>;
export type SetRoomProjectEnvelope = ReturnType<typeof makeSetRoomProjectEnvelope>;
export type StopRoomMemberRunEnvelope = ReturnType<typeof makeStopRoomMemberRunEnvelope>;
export type GrantBotProjectEnvelope = ReturnType<typeof makeGrantBotProjectEnvelope>;

export type AnyRoomManagementEnvelope =
  | CreateRoomEnvelope
  | RenameRoomEnvelope
  | AddRoomMemberEnvelope
  | RemoveRoomMemberEnvelope
  | ChangeRoomCoordinatorEnvelope
  | SetRoomProjectEnvelope
  | StopRoomMemberRunEnvelope
  | GrantBotProjectEnvelope;

export interface RoomProjectLike {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot?: string;
  readonly archivedAt?: string | null;
  readonly isScratch?: true;
}

export type RoomProjectInput = EnvironmentProject | RoomProjectLike;

export interface RoomMemberThreadInput {
  readonly threadId?: string | null;
  readonly isRunning?: boolean;
  readonly latestRunId?: string | null;
  readonly latestRunAttemptVersion?: string | null;
  readonly activeWorkItemCount?: number;
  readonly lastError?: string | null;
}

export interface RoomMemberStopTarget {
  readonly runId: RunId;
  readonly runAttemptVersion?: RunAttemptId;
}

export interface RoomActiveRunWarning {
  readonly botId: BotId;
  readonly botName: string;
  readonly hasDetectedActiveRuns: boolean;
  readonly activeDeliveryCount: number;
  readonly activePublishingCount: number;
  readonly activeWorkItemCount: number;
  readonly isThreadRunning: boolean;
  readonly totalActiveSignals: number;
  readonly willInterruptActiveRuns: true;
  readonly message: string;
}

export interface RoomMemberProjection {
  readonly botId: BotId;
  readonly name: string;
  readonly avatar: string | null;
  readonly botLifecycle: DomainBot["lifecycle"] | "missing";
  readonly memberStatus: DomainRoomMember["status"];
  readonly isCoordinator: boolean;
  readonly isRunning: boolean;
  readonly activeWorkItemCount: number;
  readonly activeDeliveryCount: number;
  readonly pendingDeliveryCount: number;
  readonly hasProjectGrant: boolean;
  readonly stopTarget: RoomMemberStopTarget | null;
  readonly canSetAsCoordinator: boolean;
  readonly canRemove: boolean;
  readonly removeRequiresSuccessor: boolean;
  readonly removeBlockedReason: "last_member" | "no_eligible_successor" | null;
  readonly interruptWarning: RoomActiveRunWarning;
}

export interface RoomProjectOption {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string | null;
}

export interface RoomMissingProjectGrantMember {
  readonly botId: BotId;
  readonly name: string;
  readonly botLifecycle: DomainBot["lifecycle"] | "missing";
  readonly avatar: string | null;
  readonly pendingRequestId: string | null;
}

export interface RoomProjectGrantBlocker {
  readonly kind: "grantRequired";
  readonly roomId: RoomId;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly missingMembers: ReadonlyArray<RoomMissingProjectGrantMember>;
  readonly message: string;
}

export interface RoomCreateCandidateBot {
  readonly botId: BotId;
  readonly name: string;
  readonly avatar: string | null;
  readonly lifecycle: DomainBot["lifecycle"];
}

export interface RoomCreateCandidates {
  readonly activeBots: ReadonlyArray<RoomCreateCandidateBot>;
  readonly projectOptions: ReadonlyArray<RoomProjectOption>;
}

export interface RoomProjectedState {
  readonly room: DomainRoom;
  readonly roomId: RoomId;
  readonly name: string;
  readonly revision: Revision;
  readonly coordinatorBotId: BotId;
  readonly coordinatorName: string | null;
  readonly projectId: ProjectId | null;
  readonly projectName: string | null;
  readonly projectGrantBlocker: RoomProjectGrantBlocker | null;
  readonly members: ReadonlyArray<RoomMemberProjection>;
  readonly headerMembers: ReadonlyArray<RoomHeaderMember>;
  readonly avatarStackMembers: ReadonlyArray<RoomAvatarMember>;
  readonly availableBots: ReadonlyArray<ContactIdentity>;
  readonly availableHeaderBots: ReadonlyArray<RoomHeaderMember>;
  readonly eligibleCoordinatorSuccessors: ReadonlyArray<RoomMemberProjection>;
  readonly projectOptions: ReadonlyArray<RoomProjectOption>;
  readonly companionModel: RoomCompanionModel;
}

export type RoomCreatePlan =
  | {
      readonly kind: "ready";
      readonly envelope: CreateRoomEnvelope;
    }
  | {
      readonly kind: "invalid";
      readonly reason:
        | "empty_name"
        | "no_members"
        | "coordinator_not_selected"
        | "inactive_bot"
        | "scratch_project_forbidden"
        | "unknown_project";
      readonly message: string;
    };

export type RoomRenamePlan =
  | {
      readonly kind: "ready";
      readonly expectedRevision: Revision;
      readonly name: string;
      readonly envelope: RenameRoomEnvelope;
    }
  | {
      readonly kind: "unchanged";
      readonly message: string;
    }
  | {
      readonly kind: "invalid";
      readonly reason: "empty_name";
      readonly message: string;
    };

export type RoomAddMemberPlan =
  | {
      readonly kind: "ready";
      readonly expectedRevision: Revision;
      readonly botId: BotId;
      readonly envelope: AddRoomMemberEnvelope;
    }
  | {
      readonly kind: "unavailable" | "invalid";
      readonly reason: "bot_not_found" | "bot_not_active" | "already_member";
      readonly message: string;
    };

export type RoomRemoveMemberPlan =
  | {
      readonly kind: "ready";
      readonly expectedRevision: Revision;
      readonly botId: BotId;
      readonly successorCoordinatorBotId?: BotId;
      readonly warning: RoomActiveRunWarning;
      readonly envelope: RemoveRoomMemberEnvelope;
    }
  | {
      readonly kind: "successorRequired";
      readonly botId: BotId;
      readonly botName: string;
      readonly eligibleSuccessors: ReadonlyArray<RoomMemberProjection>;
      readonly warning: RoomActiveRunWarning;
      readonly message: string;
    }
  | {
      readonly kind: "unavailable";
      readonly botId: BotId;
      readonly reason: "not_member" | "last_member" | "no_eligible_successor" | "invalid_successor";
      readonly message: string;
    };

export type RoomChangeCoordinatorPlan =
  | {
      readonly kind: "ready";
      readonly expectedRevision: Revision;
      readonly coordinatorBotId: BotId;
      readonly envelope: ChangeRoomCoordinatorEnvelope;
    }
  | {
      readonly kind: "unchanged";
      readonly coordinatorBotId: BotId;
      readonly message: string;
    }
  | {
      readonly kind: "unavailable" | "invalid";
      readonly reason: "not_member" | "bot_not_active" | "coordinator_required";
      readonly message: string;
    };

export type RoomSetProjectPlan =
  | {
      readonly kind: "ready";
      readonly expectedRevision: Revision;
      readonly projectId: ProjectId | null;
      readonly projectTitle: string | null;
      readonly envelope: SetRoomProjectEnvelope;
    }
  | {
      readonly kind: "unchanged";
      readonly projectId: ProjectId | null;
      readonly message: string;
    }
  | {
      readonly kind: "invalid";
      readonly reason: "scratch_project_forbidden" | "unknown_project";
      readonly message: string;
    }
  | RoomProjectGrantBlocker;

export type RoomStopMemberRunPlan =
  | {
      readonly kind: "ready";
      readonly botId: BotId;
      readonly runId: RunId;
      readonly envelope: StopRoomMemberRunEnvelope;
    }
  | {
      readonly kind: "unavailable";
      readonly botId: BotId;
      readonly message: string;
    };

export type RoomCommandDispatchOutcome =
  | {
      readonly kind: "accepted";
      readonly receipt: CommandReceipt;
    }
  | {
      readonly kind: "error";
      readonly reason: "rejected" | "version_conflict" | "dispatch_failure" | "unknown_outcome";
      readonly receipt?: CommandReceipt;
      readonly message: string;
    };

export type RoomManageIntent =
  | "manage"
  | "rename"
  | "mount_project"
  | "change_coordinator"
  | "remove_member";
