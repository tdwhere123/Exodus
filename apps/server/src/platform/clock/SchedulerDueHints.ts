import * as Context from "effect/Context";

import * as DueHint from "./DueHint.ts";

export class ObservationPollDueHint extends Context.Reference<DueHint.DueHint | undefined>(
  "@exodus/server/platform/clock/ObservationPollDueHint",
  { defaultValue: () => undefined },
) {}

export class WorkflowWaitDueHint extends Context.Reference<DueHint.DueHint | undefined>(
  "@exodus/server/platform/clock/WorkflowWaitDueHint",
  { defaultValue: () => undefined },
) {}

export class ObservationExecutionDueHint extends Context.Reference<DueHint.DueHint | undefined>(
  "@exodus/server/platform/clock/ObservationExecutionDueHint",
  { defaultValue: () => undefined },
) {}
