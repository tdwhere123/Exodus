import * as Schema from "effect/Schema";
import { BotId } from "../../protocol/identity/ids.ts";
import { MessageId, RunId, ThreadId } from "../../protocol/identity/baseSchemas.ts";
import { FileContentRevision } from "../../workspace/files/collaboration.ts";

export const EditorMaterialSummaryInput = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
});
export type EditorMaterialSummaryInput = typeof EditorMaterialSummaryInput.Type;

export const EditorMaterialSummaryResponse = Schema.Union([
  Schema.Struct({ kind: Schema.Literals(["unavailable", "unconfirmed"]) }),
  Schema.Struct({
    kind: Schema.Literal("summary"),
    attempts: Schema.Array(
      Schema.Struct({
        runId: RunId,
        botId: BotId,
        revision: FileContentRevision,
        selection: Schema.NullOr(Schema.Struct({ from: Schema.Int, to: Schema.Int })),
        selected: Schema.Struct({
          name: Schema.Boolean,
          selection: Schema.Boolean,
          diagnostics: Schema.Boolean,
        }),
        preparation: Schema.Literals(["unconfirmed", "prepared", "ambiguous"]),
        processed: Schema.NullOr(Schema.Boolean),
        provided: Schema.Literals(["unconfirmed", "request_attached"]),
        modelRead: Schema.Literal("unknown"),
      }),
    ),
  }),
]);
export type EditorMaterialSummaryResponse = typeof EditorMaterialSummaryResponse.Type;
