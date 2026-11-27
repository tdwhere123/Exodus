import type { ExperiencePort as ExperiencePortContract } from "@exodus/contracts/source";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const DisabledExperiencePort: ExperiencePortContract = {
  retrieve: Effect.fn("ExperiencePort.retrieveDisabled")(() =>
    Effect.succeed({ kind: "disabled" } as const),
  ),
};

export const ExperiencePort = Context.Reference<ExperiencePortContract>(
  "@exodus/server/exodus/experience/ExperiencePort",
  { defaultValue: () => DisabledExperiencePort },
);
