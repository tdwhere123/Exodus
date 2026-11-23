import * as Schema from "effect/Schema";

import { RunId, ThreadId } from "../baseSchemas.ts";
import { TurnTokenUsage } from "../providerRuntime.ts";
import { CommandError } from "./command.ts";
import { PiModelSelection } from "./domain.ts";
import { RequestId, Revision } from "./ids.ts";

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

export const ModelReadiness = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready"), model: PiModelSelection }),
  Schema.Struct({
    status: Schema.Literal("not_ready"),
    reason: Schema.Literals(["unconfigured", "unavailable"]),
  }),
]);
export type ModelReadiness = typeof ModelReadiness.Type;

export const PersonaWriteResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("written"), revision: Revision }),
  Schema.Struct({ status: Schema.Literal("revision_conflict"), actualRevision: Revision }),
  Schema.Struct({ status: Schema.Literal("permission_denied") }),
]);
export type PersonaWriteResult = typeof PersonaWriteResult.Type;
