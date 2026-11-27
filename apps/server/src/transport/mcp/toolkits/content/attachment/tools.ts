import { McpAttachmentInput } from "../../../../../protocol/command/remoteProjectTools.ts";
import {
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
} from "@exodus/contracts/content";
import { MessageId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { OrchestrationV2RunStatus } from "@exodus/contracts/execution";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as ServerSecretStore from "../../../../../access/secrets/ServerSecretStore.ts";
import * as ServerConfig from "../../../../../platform/config/ServerConfig.ts";
import * as DocumentText from "../../../../../content/attachment/DocumentText.ts";
import { ExodusToolCategoryTag } from "../../../../../access/tool-policy/toolExposurePolicy.ts";
import * as ThreadManagementService from "../../../../../execution/engine/threads/ThreadManagementService.ts";
import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    ServerSecretStore.ServerSecretStore,
    FileSystem.FileSystem,
    SecureRandom.SecureRandom,
  ],
};
const AttachmentUploadTool = Tool.make("exodus_attachment_prepare_upload", {
  ...shared,
  description:
    "Get an upload URL. POST the file's exact bytes to `uploadUrl` (else this server's `relativeUrl`), then send via `exodus_thread_send_attachments` with the returned `attachmentId`.",
  parameters: Schema.Struct({ upload: AttachmentCreateUploadUrlInput }),
  success: Schema.Struct({
    ...AttachmentCreateUploadUrlResult.fields,
    uploadUrl: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "conversation_attachment");
const AttachmentDiscardTool = Tool.make("exodus_attachment_discard", {
  ...shared,
  description: "Discard a pending upload (not a sent attachment).",
  parameters: AttachmentDeleteInput,
  success: Schema.Struct({}),
})
  .annotate(Tool.Destructive, true)
  .annotate(ExodusToolCategoryTag, "conversation_attachment");
const AttachmentSendTool = Tool.make("exodus_thread_send_attachments", {
  ...shared,
  dependencies: [...shared.dependencies, DocumentText.DocumentText],
  description:
    "Send uploaded attachments as a new message to a thread. No retry key. Target modes cannot exceed yours. Success does not mean the provider read them or finished.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    message: Schema.optional(Schema.String.check(Schema.isMaxLength(120000))),
    attachments: Schema.Array(McpAttachmentInput).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(8),
    ),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    messageId: MessageId,
    runId: RunId,
    status: OrchestrationV2RunStatus,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ExodusToolCategoryTag, "conversation_attachment");
export const AttachmentToolkit = Toolkit.make(
  AttachmentUploadTool,
  AttachmentDiscardTool,
  AttachmentSendTool,
);
