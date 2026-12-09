import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { SourceId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { SourceRef } from "@exodus/contracts/source";
import type { WorkAttempt } from "@exodus/contracts/work";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { SchemaError } from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";

type Authorization = SourceAuthorization["Service"];
export type ToolExecutionCredential = Required<
  Parameters<Authorization["readAuthorizedToolIds"]>[0]
>;

/**
 * @effect-expect-leaking SqlClient
 * Store reads use the transaction's connection.
 */
export class RichContentSources extends Context.Service<
  RichContentSources,
  {
    readonly readToolExecutionCaller: (
      authorization: Authorization,
      credential: ToolExecutionCredential,
      toolName: string,
    ) => Effect.Effect<ExecutionCallerContext | undefined, InternalFault>;
    readonly lookupFormalSource: (
      sourceId: SourceId,
    ) => Effect.Effect<SourceRef | undefined, SqlError | SchemaError, SqlClient.SqlClient>;
    readonly readWorkAttemptByChildThread: (
      threadId: ThreadId,
    ) => Effect.Effect<
      Pick<WorkAttempt, "bindingId" | "workItemId"> | undefined,
      SqlError | SchemaError,
      SqlClient.SqlClient
    >;
  }
>()("@exodus/server/content/rich/richContentSources") {}
