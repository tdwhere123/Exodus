import {
  ApproveProjectGrantRequestCommand,
  ProjectGrantRequestUserCommands,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
  ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";

export type ProjectGrantRequestCommandTag =
  | typeof ApproveProjectGrantRequestCommand
  | typeof RejectProjectGrantRequestCommand;

const projectGrantRequestCommands = new Set<string>(ProjectGrantRequestUserCommands);

export const isProjectGrantRequestCommand = (
  command: ExodusCommandTag,
): command is ProjectGrantRequestCommandTag => projectGrantRequestCommands.has(command);

export const dispatchProjectGrantRequestCommand = Effect.fn(
  "ProjectGrantRequestStore.dispatch",
)(function* (
  _envelope: CommandEnvelope<ProjectGrantRequestCommandTag>,
): Effect.fn.Return<CommandReceipt<ProjectGrantRequestCommandTag>, CommandError> {
  return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
});
