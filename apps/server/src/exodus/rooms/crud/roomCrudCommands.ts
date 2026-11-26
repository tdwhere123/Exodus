import { PositiveInt } from "@exodus/contracts";
import {
  AddRoomMemberPayload,
  AddRoomMemberResult,
  ChangeRoomCoordinatorPayload,
  type CommandEnvelope,
  type CommandError,
  CreateRoomPayload,
  CreateRoomResult,
  RemoveRoomMemberPayload,
  RemoveRoomMemberResult,
  RenameRoomPayload,
  type Revision,
  Room,
  RoomAddMemberCommand,
  RoomChangeCoordinatorCommand,
  RoomCreateCommand,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomSetProjectCommand,
  SetRoomProjectPayload,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import type { CommandAdmission } from "../../admission/CommandAdmission.ts";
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

type RoomCommandWrite = Parameters<CommandAdmission["Service"]["admit"]>[1];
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

const encodeCreateResult = Schema.encodeEffect(CreateRoomResult);
const encodeRoomResult = Schema.encodeEffect(Room);
const encodeAddMemberResult = Schema.encodeEffect(AddRoomMemberResult);
const encodeRemoveMemberResult = Schema.encodeEffect(RemoveRoomMemberResult);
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

function checkRevisionEnvelope(
  envelopeExpectedVersion: CommandEnvelope["expectedVersion"],
  payloadExpectedRevision: Revision,
) {
  if (envelopeExpectedVersion !== null && envelopeExpectedVersion !== payloadExpectedRevision) {
    return Effect.fail({
      _tag: "version_conflict",
      expectedVersion: envelopeExpectedVersion,
      actualVersion: PositiveInt.make(payloadExpectedRevision),
    } as const);
  }
  return Effect.void;
}

function encodeOutcomeValue<A>(
  encode: (value: A) => Effect.Effect<unknown, Schema.SchemaError>,
  value: A,
) {
  return encode(value).pipe(
    Effect.mapError(() => internalFault),
    Effect.map((encoded) => encoded as CommandEnvelope["payload"]),
  );
}

const createRoom = Effect.fn("RoomCrudCommands.create")(function* (envelope: CommandEnvelope) {
  if (envelope.expectedVersion !== null) return yield* Effect.fail(unavailableError);
  const payload = yield* decodePayload(decodeCreate, envelope.payload);
  const { result, changes } = yield* createRoomInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  const value = yield* encodeOutcomeValue(encodeCreateResult, result);
  return { value, changes, effects: [] as const };
});

const renameRoom = Effect.fn("RoomCrudCommands.rename")(function* (envelope: CommandEnvelope) {
  const payload = yield* decodePayload(decodeRename, envelope.payload);
  yield* checkRevisionEnvelope(envelope.expectedVersion, payload.expectedRevision);
  const { room, changes } = yield* renameRoomInTx(payload).pipe(Effect.mapError(mapRoomStoreError));
  const value = yield* encodeOutcomeValue(encodeRoomResult, room);
  return { value, changes, effects: [] as const };
});

const addMember = Effect.fn("RoomCrudCommands.addMember")(function* (envelope: CommandEnvelope) {
  const payload = yield* decodePayload(decodeAddMember, envelope.payload);
  yield* checkRevisionEnvelope(envelope.expectedVersion, payload.expectedRevision);
  const { result, changes } = yield* addRoomMemberInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  const value = yield* encodeOutcomeValue(encodeAddMemberResult, result);
  return { value, changes, effects: [] as const };
});

const removeMember = Effect.fn("RoomCrudCommands.removeMember")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodePayload(decodeRemoveMember, envelope.payload);
  yield* checkRevisionEnvelope(envelope.expectedVersion, payload.expectedRevision);
  const { result, changes } = yield* removeRoomMemberInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  const interrupted = yield* interruptRemovedMemberRepliesInTx({
    roomId: payload.roomId,
    botId: payload.botId,
    bindingIds: result.invalidatedBindingIds,
  });
  const value = yield* encodeOutcomeValue(encodeRemoveMemberResult, result);
  return { value, changes: [...changes, ...interrupted.changes], effects: [] as const };
});

const changeCoordinator = Effect.fn("RoomCrudCommands.changeCoordinator")(function* (
  envelope: CommandEnvelope,
) {
  const payload = yield* decodePayload(decodeChangeCoordinator, envelope.payload);
  yield* checkRevisionEnvelope(envelope.expectedVersion, payload.expectedRevision);
  const { room, changes } = yield* changeRoomCoordinatorInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  const value = yield* encodeOutcomeValue(encodeRoomResult, room);
  return { value, changes, effects: [] as const };
});

const setProject = Effect.fn("RoomCrudCommands.setProject")(function* (envelope: CommandEnvelope) {
  const payload = yield* decodePayload(decodeSetProject, envelope.payload);
  yield* checkRevisionEnvelope(envelope.expectedVersion, payload.expectedRevision);
  const { room, changes } = yield* setRoomProjectInTx(payload).pipe(
    Effect.mapError(mapRoomStoreError),
  );
  const value = yield* encodeOutcomeValue(encodeRoomResult, room);
  return { value, changes, effects: [] as const };
});

export const roomCrudCommandHandlers: ReadonlyMap<
  string,
  (envelope: CommandEnvelope) => RoomCommandWrite
> = new Map<string, (envelope: CommandEnvelope) => RoomCommandWrite>([
  [RoomCreateCommand, createRoom],
  [RoomRenameCommand, renameRoom],
  [RoomAddMemberCommand, addMember],
  [RoomRemoveMemberCommand, removeMember],
  [RoomChangeCoordinatorCommand, changeCoordinator],
  [RoomSetProjectCommand, setProject],
]);
