import type {
  Bot,
  BotProjectGrant,
  CurrentBindingScope,
  CurrentExecutionBinding,
  ExecutionBindingProjection,
} from "@exodus/contracts/protocol/identity";
import type { Room, RoomMember } from "@exodus/contracts/conversation";

export interface RoomBindingState {
  readonly bots: Readonly<Record<string, Bot>>;
  readonly grants: Readonly<Record<string, BotProjectGrant>>;
  readonly bindings: Readonly<Record<string, ExecutionBindingProjection>>;
  readonly currentBindings: Readonly<Record<string, CurrentExecutionBinding>>;
  readonly rooms: Readonly<Record<string, Room>>;
  readonly roomMembers: Readonly<Record<string, RoomMember>>;
}

export function currentBindingKey(scope: CurrentBindingScope): string {
  return JSON.stringify(
    scope.kind === "conversation"
      ? [scope.kind, scope.conversationId]
      : [scope.kind, scope.roomId, scope.botId, scope.scopeProjectId],
  );
}

export function grantKey(botId: string, projectId: string): string {
  return JSON.stringify([botId, projectId]);
}

// This selector is for projects already supplied by the host. A missing
// override is distinct from a user explicitly revoking the built-in read grant.
export function canReadRegisteredProject(
  state: Pick<RoomBindingState, "grants">,
  botId: string,
  projectId: string,
) {
  return state.grants[grantKey(botId, projectId)]?.status !== "revoked";
}

export function skillConfigKey(botId: string, skillId: string): string {
  return JSON.stringify([botId, skillId]);
}

export function roomMemberKey(roomId: string, botId: string): string {
  return JSON.stringify([roomId, botId]);
}

export function selectRoomQueuePointer(
  state: RoomBindingState,
  roomId: Room["roomId"],
  botId: Bot["botId"],
) {
  const room = state.rooms[roomId];
  if (
    !room ||
    state.bots[botId]?.lifecycle !== "active" ||
    state.roomMembers[roomMemberKey(roomId, botId)]?.status !== "active"
  )
    return undefined;
  const scopeProjectId =
    room.projectId !== null && canReadRegisteredProject(state, botId, room.projectId)
      ? room.projectId
      : null;
  const pointer =
    state.currentBindings[
      currentBindingKey({ kind: "room_member", roomId, botId, scopeProjectId })
    ];
  if (pointer === undefined) return undefined;
  return state.bindings[pointer.bindingId]?.status === "invalidated" ? undefined : pointer;
}

export function roomQueueVisibilityChanged(previous: RoomBindingState, next: RoomBindingState) {
  if (
    previous.rooms === next.rooms &&
    previous.roomMembers === next.roomMembers &&
    previous.bots === next.bots &&
    previous.grants === next.grants &&
    previous.bindings === next.bindings
  )
    return false;
  return Object.values(next.currentBindings).some(({ scope }) => {
    if (scope.kind !== "room_member") return false;
    return (
      selectRoomQueuePointer(previous, scope.roomId, scope.botId)?.bindingId !==
      selectRoomQueuePointer(next, scope.roomId, scope.botId)?.bindingId
    );
  });
}
