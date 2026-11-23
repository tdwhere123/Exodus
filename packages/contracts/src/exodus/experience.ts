import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { InternalFault } from "./command.ts";
import { SourceRevisionRef } from "./sources.ts";

export const ExperienceQuery = Schema.Struct({
  query: Schema.String,
});
export type ExperienceQuery = typeof ExperienceQuery.Type;

export const ExperienceResult = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("disabled") }),
  Schema.Struct({
    kind: Schema.Literal("retrieved"),
    fragments: Schema.Array(
      Schema.Struct({
        source: SourceRevisionRef,
        text: Schema.String,
      }),
    ),
  }),
]);
export type ExperienceResult = typeof ExperienceResult.Type;

/** Context assembly opens this port with a trusted scope and revalidates the returned sources. */
export interface ExperiencePort {
  readonly retrieve: (query: ExperienceQuery) => Effect.Effect<ExperienceResult, InternalFault>;
}
