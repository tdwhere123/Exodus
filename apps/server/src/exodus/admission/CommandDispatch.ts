import type { CommandEnvelope } from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { projectGrantCommandHandlers } from "../authorization/ProjectGrants.ts";
import { makeBotCommandHandlers } from "../bots/botCommands.ts";
import { mainCommandHandlers } from "../main/mainCommands.ts";
import { makePersonaCommandHandlers } from "../persona/PersonaCommands.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { ExodusRuntimeAdapter, MAIN_RUNTIME_COMMANDS } from "../runtime/ExodusRuntimeAdapter.ts";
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
      ...mainCommandHandlers,
    ]);
  }),
);

export const makeCommandDispatch = Effect.fn("ExodusCommandDispatch.make")(function* () {
  const handlers = yield* CommandHandlers;
  const admission = yield* CommandAdmission;
  const adapter = Option.getOrUndefined(yield* Effect.serviceOption(ExodusRuntimeAdapter));

  return Effect.fn("ExodusCommandDispatch.dispatch")(function* (envelope: CommandEnvelope) {
    const handler = handlers.get(envelope.command);
    if (handler !== undefined) {
      return yield* admission.admit(
        envelope,
        Effect.suspend(() => handler(envelope)),
      );
    }
    if (adapter !== undefined && MAIN_RUNTIME_COMMANDS.has(envelope.command)) {
      return yield* adapter.dispatchMainCommand(envelope);
    }
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  });
});
