import * as Schema from "effect/Schema";
import { StartWorkerPayload } from "../../work/item/work.ts";
import {
  BindingId,
  ConversationId,
  EntityVersion,
  RequestId,
} from "../../protocol/identity/ids.ts";
import { RunId, TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";

export const WorkLocationAction = Schema.Literals(["write", "execute", "worker"]);
export type WorkLocationAction = typeof WorkLocationAction.Type;

const location = {
  bindingId: BindingId,
  bindingVersion: EntityVersion,
  environmentId: TrimmedNonEmptyString,
  cwd: TrimmedNonEmptyString,
};
export const WorkLocationTarget = Schema.Struct({
  ...location,
  action: WorkLocationAction,
  // The exact operation being approved, not a reusable permission for this target.
  operationId: TrimmedNonEmptyString,
  // Trusted adapter's complete action input, also shown by the confirmation caller.
  operation: TrimmedNonEmptyString.check(Schema.isMaxLength(16_384)),
});
export type WorkLocationTarget = typeof WorkLocationTarget.Type;

export const WorkLocationRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("read"), conversationId: ConversationId }),
  Schema.Struct({
    action: Schema.Literal("set_lock"),
    requestId: RequestId,
    conversationId: ConversationId,
    expectedVersion: EntityVersion,
    bindingId: BindingId,
    bindingVersion: EntityVersion,
    locked: Schema.Boolean,
  }),
  Schema.Struct({
    action: Schema.Literal("confirm"),
    requestId: RequestId,
    conversationId: ConversationId,
    expectedVersion: EntityVersion,
    target: Schema.Union([
      Schema.Struct({
        ...location,
        action: Schema.Literal("worker"),
        runId: RunId,
        payload: StartWorkerPayload,
      }),
      Schema.Struct({
        ...location,
        action: Schema.Literal("write"),
        runId: RunId,
        toolCallId: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
        tool: Schema.Literals(["write", "edit"]),
        // Digest of the proposed content or ordered replacements. The adapter derives
        // this independently from the arguments it actually executes.
        inputSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      }),
      Schema.Struct({
        ...location,
        action: Schema.Literal("execute"),
        tool: Schema.optionalKey(Schema.Literals(["bash", "powershell"])),
        runId: RunId,
        toolCallId: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
        // Shell whitespace is significant, including trailing newlines.
        command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16384)),
      }),
    ]),
  }),
]);
export type WorkLocationRequest = typeof WorkLocationRequest.Type;
