import * as Context from "effect/Context";

import * as DueHint from "../../../scheduling/DueHint.ts";

export class ScheduleDueHint extends Context.Reference<ReturnType<typeof DueHint.make> | undefined>(
  "@exodus/server/exodus/observation/ScheduleDueHint",
  { defaultValue: () => undefined },
) {}
