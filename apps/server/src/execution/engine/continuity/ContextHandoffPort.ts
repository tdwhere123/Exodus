import type { ExecutionSnapshot } from "@exodus/contracts/execution";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { SchemaError } from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";

import type { ContextReferenceMaterial } from "../../context/contextMaterial.ts";

export interface TurnHandoffDelivery {
  readonly prepareReferences: Effect.Effect<
    ReadonlyArray<ContextReferenceMaterial>,
    SqlError | SchemaError | InternalFault
  >;
  readonly reserve: (assemblyId: string) => Effect.Effect<boolean, SqlError>;
  readonly settle: Effect.Effect<void, SqlError>;
}

export class ContextHandoffPort extends Context.Service<
  ContextHandoffPort,
  {
    readonly forTurn: (input: {
      readonly snapshot: ExecutionSnapshot & {
        readonly explicitSources?: ReadonlyArray<SourceRevisionRef>;
      };
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }) => TurnHandoffDelivery;
  }
>()("@exodus/server/execution/engine/continuity/ContextHandoffPort") {}
