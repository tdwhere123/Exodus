import type { CommandEnvelope } from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { projectGrantCommandHandlers } from "../authorization/ProjectGrants.ts";
import { makeBotCommandHandlers } from "../bots/botCommands.ts";
import { makePersonaCommandHandlers } from "../persona/PersonaCommands.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { CommandAdmission } from "./CommandAdmission.ts";

type CommandHandler = (
  envelope: CommandEnvelope,
) => Parameters<CommandAdmission["Service"]["admit"]>[1];

export class CommandHandlers extends Context.Reference<ReadonlyMap<string, CommandHandler>>(
  "@exodus/server/exodus/admission/CommandHandlers",
  { defaultValue: () => projectGrantCommandHandlers },
) {}

export const layerCommandHandlers = Layer.effect(
  CommandHandlers,
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments;
    return new Map([
      ...projectGrantCommandHandlers,
      ...makePersonaCommandHandlers(documents),
      ...makeBotCommandHandlers(documents),
    ]);
  }),
);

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
