import type { ExperienceQuery, ExperienceResult, InternalFault } from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class ExperiencePort extends Context.Service<
  ExperiencePort,
  {
    readonly retrieve: (query: ExperienceQuery) => Effect.Effect<ExperienceResult, InternalFault>;
  }
>()("@exodus/server/exodus/experience/ExperiencePort") {}

const retrieve = Effect.fn("ExperiencePort.retrieve")((_query: ExperienceQuery) =>
  Effect.succeed<ExperienceResult>({ kind: "disabled" }),
);

export const DisabledExperiencePort = ExperiencePort.of({ retrieve });

export const layerDisabled = Layer.succeed(ExperiencePort, DisabledExperiencePort);
