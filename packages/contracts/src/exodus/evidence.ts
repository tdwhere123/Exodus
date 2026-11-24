import * as Schema from "effect/Schema";

import { CommandId, RunId, ThreadId, TrimmedNonEmptyString } from "../identity/baseSchemas.ts";
import { ReceiptId, RequestId, WorkAttemptId } from "./ids.ts";

export const EvidenceQueryRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("request"), requestId: RequestId }),
  Schema.Struct({ kind: Schema.Literal("receipt"), receiptId: ReceiptId }),
  Schema.Struct({ kind: Schema.Literal("attempt"), attemptId: WorkAttemptId }),
]);
export type EvidenceQueryRequest = typeof EvidenceQueryRequest.Type;

export const EvidenceQueryResponse = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("not_found") }),
  Schema.Struct({
    kind: Schema.Literal("found"),
    requestId: Schema.NullOr(RequestId),
    receiptId: Schema.NullOr(ReceiptId),
    attemptId: Schema.NullOr(WorkAttemptId),
    receiptOutcome: Schema.NullOr(Schema.Literals(["success", "error"])),
    effects: Schema.Array(
      Schema.Struct({
        effectId: TrimmedNonEmptyString,
        status: Schema.Literals(["pending", "running", "succeeded", "failed", "cancelled"]),
      }),
    ),
    native: Schema.Array(
      Schema.Struct({
        commandId: CommandId,
        threadId: ThreadId,
        runId: Schema.NullOr(RunId),
      }),
    ),
  }),
]);
export type EvidenceQueryResponse = typeof EvidenceQueryResponse.Type;
