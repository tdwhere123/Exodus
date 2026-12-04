import type { ExperiencePort as ExperiencePortContract } from "@exodus/contracts/source";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** `degrade` skips memory after a retrieval fault. `reject` fails the turn. Returned fragments are always reauthorized. */
export type ExperienceRetrievalFaultMode = "degrade" | "reject";

export const ExperienceRetrievalPolicy = Context.Reference<ExperienceRetrievalFaultMode>(
  "@exodus/server/source/experience/ExperienceRetrievalPolicy",
  { defaultValue: () => "degrade" },
);

export const DisabledExperiencePort: ExperiencePortContract = {
  retrieve: Effect.fn("ExperiencePort.retrieveDisabled")(() =>
    Effect.succeed({ kind: "disabled" } as const),
  ),
};

export const ExperiencePort = Context.Reference<ExperiencePortContract>(
  "@exodus/server/source/experience/ExperiencePort",
  { defaultValue: () => DisabledExperiencePort },
);
