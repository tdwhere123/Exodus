import * as Context from "effect/Context";

import * as DueHint from "../../platform/clock/DueHint.ts";

export class ScheduleDueHint extends Context.Reference<ReturnType<typeof DueHint.make> | undefined>(
  "@exodus/server/observation/subscription/ScheduleDueHint",
  { defaultValue: () => undefined },
) {}
