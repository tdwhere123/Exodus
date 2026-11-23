import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { executionDispatchSelection, validateExecutionModelSelection } from "./executionStart.ts";

it.effect("carries explicit reasoning off through the native dispatch selection", () =>
  Effect.gen(function* () {
    const selection = yield* validateExecutionModelSelection({
      instanceId: "pi-local",
      model: "local/concrete-model",
      effort: "off",
    });
    expect(executionDispatchSelection(selection)).toEqual({
      instanceId: "pi-local",
      model: "local/concrete-model",
      options: [{ id: "thinking", value: "off" }],
    });
  }),
);
