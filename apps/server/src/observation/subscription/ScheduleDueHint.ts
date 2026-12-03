import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import * as SchedulerDueHints from "../../platform/clock/SchedulerDueHints.ts";
import * as DueHint from "../../platform/clock/DueHint.ts";

export class ScheduleDueHint extends Context.Reference<ReturnType<typeof DueHint.make> | undefined>(
  "@exodus/server/observation/subscription/ScheduleDueHint",
  { defaultValue: () => undefined },
) {}

const dueHintMake = () => DueHint.acquire();

export const layerObservationSchedulerHints = Layer.mergeAll(
  Layer.effect(ScheduleDueHint, dueHintMake()),
  Layer.effect(SchedulerDueHints.ObservationPollDueHint, dueHintMake()),
  Layer.effect(SchedulerDueHints.WorkflowWaitDueHint, dueHintMake()),
  Layer.effect(SchedulerDueHints.ObservationExecutionDueHint, dueHintMake()),
);
