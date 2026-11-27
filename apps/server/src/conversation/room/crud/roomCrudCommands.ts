import {
  AddRoomMemberPayload,
  ChangeRoomCoordinatorPayload,
  CreateRoomPayload,
  RemoveRoomMemberPayload,
  RenameRoomPayload,
  RoomAddMemberCommand,
  RoomChangeCoordinatorCommand,
  RoomCreateCommand,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomSetProjectCommand,
  SetRoomProjectPayload,
  type RoomCommand,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandError } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import type { CommandWrite } from "../../../execution/binding/CommandAdmission.ts";
import { interruptRemovedMemberRepliesInTx } from "../timeline/roomMemberInterrupt.ts";
import {
  RoomRowIntegrityError,
  type RoomStoreError,
  addRoomMemberInTx,
  changeRoomCoordinatorInTx,
  createRoomInTx,
  renameRoomInTx,
  removeRoomMemberInTx,
  setRoomProjectInTx,
} from "./roomStore.ts";

export type RoomCrudCommandTag = Extract<
  RoomCommand["command"],
  | typeof RoomCreateCommand
  | typeof RoomRenameCommand
  | typeof RoomAddMemberCommand
  | typeof RoomRemoveMemberCommand
  | typeof RoomChangeCoordinatorCommand
  | typeof RoomSetProjectCommand
>;

type PreconditionError = Extract<
  CommandError,
  {
    readonly _tag:
      | "configuration_unavailable"
      | "target_invalidated"
      | "version_conflict"
      | "permission_denied"
      | "internal_fault";
  }
>;

const unavailableError: PreconditionError = { _tag: "configuration_unavailable" };
const invalidatedError: PreconditionError = { _tag: "target_invalidated" };
const deniedError: PreconditionError = { _tag: "permission_denied" };
const internalFault: PreconditionError = { _tag: "internal_fault" };

const decodeCreate = Schema.decodeUnknownEffect(CreateRoomPayload);
const decodeRename = Schema.decodeUnknownEffect(RenameRoomPayload);
const decodeAddMember = Schema.decodeUnknownEffect(AddRoomMemberPayload);
const decodeRemoveMember = Schema.decodeUnknownEffect(RemoveRoomMemberPayload);
const decodeChangeCoordinator = Schema.decodeUnknownEffect(ChangeRoomCoordinatorPayload);
const decodeSetProject = Schema.decodeUnknownEffect(SetRoomProjectPayload);
const isRoomRowIntegrityError = Schema.is(RoomRowIntegrityError);

function mapRoomStoreError(error: RoomStoreError | SqlError): PreconditionError | SqlError {
  switch (error._tag) {
    case "SqlError":
      return isRoomRowIntegrityError(error.reason.cause) ? internalFault : error;
    case "version_conflict":
      return {
        _tag: "version_conflict",
        expectedVersion: error.expectedVersion,
        actualVersion: error.actualVersion,
      };
    case "coordinator_unavailable":
      return error.reason === "no_active_main_bot" ? unavailableError : invalidatedError;
    case "coordinator_successor_required":
      return error.reason === "missing_successor" || error.reason === "self_successor"
        ? deniedError
        : invalidatedError;
    case "project_unavailable":
    case "invalid_input":
      return unavailableError;
    case "room_not_found":
    case "bot_not_active":
    case "member_not_active":
      return invalidatedError;
  }
}

function decodePayload<A>(
  decode: (input: unknown) => Effect.Effect<A, Schema.SchemaError>,
  raw: unknown,
) {
  return decode(raw).pipe(Effect.mapError(() => unavailableError));
}

const applyCreateRoom = Effect.fn("RoomCrudCommands.create")(function* (
  envelope: CommandEnvelope<typeof RoomCreateCommand>,
) {
  const payload = yield* decodePayload(decodeCreate, envelope.payload);
  const { result, changes } = yield* createRoomInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  return { value: result, changes, effects: [] as const };
});

const applyRenameRoom = Effect.fn("RoomCrudCommands.rename")(function* (
  envelope: CommandEnvelope<typeof RoomRenameCommand>,
) {
  const payload = yield* decodePayload(decodeRename, envelope.payload);
  const { room, changes } = yield* renameRoomInTx(payload).pipe(Effect.mapError(mapRoomStoreError));
  return { value: room, changes, effects: [] as const };
});

const applyAddRoomMember = Effect.fn("RoomCrudCommands.addMember")(function* (
  envelope: CommandEnvelope<typeof RoomAddMemberCommand>,
) {
  const payload = yield* decodePayload(decodeAddMember, envelope.payload);
  const { result, changes } = yield* addRoomMemberInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  return { value: result, changes, effects: [] as const };
});

const applyRemoveRoomMember = Effect.fn("RoomCrudCommands.removeMember")(function* (
  envelope: CommandEnvelope<typeof RoomRemoveMemberCommand>,
) {
  const payload = yield* decodePayload(decodeRemoveMember, envelope.payload);
  const { result, changes } = yield* removeRoomMemberInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  const interrupted = yield* interruptRemovedMemberRepliesInTx({
    roomId: payload.roomId,
    botId: payload.botId,
    bindingIds: result.invalidatedBindingIds,
  });
  return { value: result, changes: [...changes, ...interrupted.changes], effects: [] as const };
});

const applyChangeRoomCoordinator = Effect.fn("RoomCrudCommands.changeCoordinator")(function* (
  envelope: CommandEnvelope<typeof RoomChangeCoordinatorCommand>,
) {
  const payload = yield* decodePayload(decodeChangeCoordinator, envelope.payload);
  const { room, changes } = yield* changeRoomCoordinatorInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  return { value: room, changes, effects: [] as const };
});

const applySetRoomProject = Effect.fn("RoomCrudCommands.setProject")(function* (
  envelope: CommandEnvelope<typeof RoomSetProjectCommand>,
) {
  const payload = yield* decodePayload(decodeSetProject, envelope.payload);
  const { room, changes } = yield* setRoomProjectInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  return { value: room, changes, effects: [] as const };
});

export function buildRoomCrudCommandWrite<K extends RoomCrudCommandTag>(
  envelope: CommandEnvelope<K>,
): CommandWrite<K>;
export function buildRoomCrudCommandWrite(
  envelope: CommandEnvelope<RoomCrudCommandTag>,
): CommandWrite<RoomCrudCommandTag> {
  switch (envelope.command) {
    case RoomCreateCommand:
      return applyCreateRoom(envelope);
    case RoomRenameCommand:
      return applyRenameRoom(envelope);
    case RoomAddMemberCommand:
      return applyAddRoomMember(envelope);
    case RoomRemoveMemberCommand:
      return applyRemoveRoomMember(envelope);
    case RoomChangeCoordinatorCommand:
      return applyChangeRoomCoordinator(envelope);
    case RoomSetProjectCommand:
      return applySetRoomProject(envelope);
  }
}
