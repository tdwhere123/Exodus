import * as Schema from "effect/Schema";

import { RunId, ThreadId } from "../../protocol/identity/baseSchemas.ts";
import { TurnTokenUsage } from "../provider/providerRuntime.ts";
import { CommandError } from "../../protocol/command/errors.ts";
import { RequestId } from "../../protocol/identity/ids.ts";

const ReportedTurnTokenUsage = TurnTokenUsage.pipe(
  Schema.refine(
    (usage): usage is TurnTokenUsage & { readonly usageStatus: "complete" | "partial" } =>
      usage.usageStatus !== "unavailable",
    { expected: "reported token usage" },
  ),
);

export const TurnRef = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  // No report means unknown usage. Zero is a reported counter in a native usage report.
  usage: Schema.NullOr(ReportedTurnTokenUsage),
});
export type TurnRef = typeof TurnRef.Type;

export const SendState = Schema.Union([
  Schema.Struct({ status: Schema.Literals(["sending", "unknown"]), requestId: RequestId }),
  Schema.Struct({
    status: Schema.Literal("native_accepted"),
    requestId: RequestId,
    threadId: ThreadId,
    runId: Schema.NullOr(RunId),
  }),
  Schema.Struct({
    status: Schema.Literal("rejected"),
    requestId: RequestId,
    error: CommandError,
  }),
]);
export type SendState = typeof SendState.Type;
