import { ProviderDriverKind, type ChatAttachment, type MessageId } from "@t3tools/contracts";
import type { ProviderAdapterV2TurnInput } from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderHost } from "@t3tools/provider-core/server/ProviderHost";
import { providerMessageTextWithAttachmentPaths } from "@t3tools/provider-core/server/attachmentPrompt";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

import { piPromptContext } from "../protocol/commands.ts";
import type { PiTurnProjectionContext, PiTurnProjectionTarget } from "./streamProjection.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");

type PiPromptFiles = Pick<
  ProviderHost["Service"],
  "resolveAttachmentPath" | "resolveExtractedTextPath"
>;

type PiPromptInput = Pick<ProviderAdapterV2TurnInput, "message" | "assembledContext">;

// Prompt preparation shares the enclosing start or steer span.
const resolvePromptPayload = Effect.fnUntraced(function* (
  files: PiPromptFiles,
  fileSystem: FileSystem.FileSystem,
  text: string,
  attachments: ReadonlyArray<ChatAttachment>,
) {
  const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
  const message = yield* providerMessageTextWithAttachmentPaths({
    text,
    attachments,
    resolveAttachmentPath: files.resolveAttachmentPath,
    resolveExtractedTextPath: files.resolveExtractedTextPath,
  });
  for (const attachment of attachments) {
    const path = files.resolveAttachmentPath(attachment);
    if (path === null) continue;
    if (attachment.mimeType.startsWith("image/")) {
      const bytes = yield* fileSystem.readFile(path);
      images.push({
        type: "image",
        data: Buffer.from(bytes).toString("base64"),
        mimeType: attachment.mimeType,
      });
    }
  }
  return { message, images };
});

export const resolvePromptRecord = Effect.fnUntraced(function* (
  files: PiPromptFiles,
  fileSystem: FileSystem.FileSystem,
  input: PiPromptInput,
) {
  const prompt = piPromptContext(input.message.text, input.assembledContext);
  const payload = yield* resolvePromptPayload(
    files,
    fileSystem,
    prompt.text,
    input.message.attachments,
  );
  return {
    type: "prompt",
    message: payload.message,
    streamingBehavior: "steer",
    ...(prompt.exodusContext === undefined ? {} : { exodusContext: prompt.exodusContext }),
    ...(payload.images.length === 0 ? {} : { images: payload.images }),
  };
});

export const steerPromptRecord = Effect.fn("PiAdapter.steerPromptRecord")(function* (
  files: PiPromptFiles,
  fileSystem: FileSystem.FileSystem,
  input: PiPromptInput,
) {
  return yield* resolvePromptRecord(files, fileSystem, input);
});

export function emitSteerStatus(
  emit: PiTurnProjectionContext["emit"],
  turn: PiTurnProjectionTarget,
  messageId: MessageId,
  status: "pending" | "completed" | "cancelled",
) {
  return emit({
    type: "steer.updated",
    driver: PI_DRIVER_KIND,
    threadId: turn.turnInput.threadId,
    runId: turn.turnInput.runId,
    messageId,
    status,
  });
}
