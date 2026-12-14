import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationCursor } from "@exodus/observation-core/source";
import type * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

/** Observation owns the authoritative reads; workspace only owns the filesystem watch. */
export interface WorkspaceFileObservationReads {
  readonly readBaselineState: (id: ObservationSubscriptionId) => Effect.Effect<
    {
      readonly cursor: ObservationCursor | null;
      readonly hasCompleteBaseline: boolean;
      readonly entities: ReadonlyArray<{ readonly entityKey: string; readonly state: unknown }>;
    },
    Schema.SchemaError | SqlError,
    SqlClient.SqlClient
  >;
  readonly readCursor: (
    id: ObservationSubscriptionId,
  ) => Effect.Effect<ObservationCursor | null, Schema.SchemaError | SqlError, SqlClient.SqlClient>;
  readonly readSubscription: (
    id: ObservationSubscriptionId,
  ) => Effect.Effect<
    ObservationSubscription | undefined,
    Schema.SchemaError | SqlError,
    SqlClient.SqlClient
  >;
}
