import type { CommandEnvelope } from "@t3tools/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import { projectGrantCommandHandlers } from "../authorization/ProjectGrants.ts";
import { CommandAdmission } from "./CommandAdmission.ts";

type CommandHandler = (
  envelope: CommandEnvelope,
) => Parameters<CommandAdmission["Service"]["admit"]>[1];

export class CommandHandlers extends Context.Reference<ReadonlyMap<string, CommandHandler>>(
  "t3/exodus/admission/CommandHandlers",
  { defaultValue: () => projectGrantCommandHandlers },
) {}

export const makeCommandDispatch = Effect.fn("ExodusCommandDispatch.make")(function* () {
  const handlers = yield* CommandHandlers;
  const admission = yield* CommandAdmission;
  return Effect.fn("ExodusCommandDispatch.dispatch")(function* (envelope: CommandEnvelope) {
    const handler = handlers.get(envelope.command);
    if (handler === undefined) {
      return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
    }
    return yield* admission.admit(
      envelope,
      Effect.suspend(() => handler(envelope)),
    );
  });
});
