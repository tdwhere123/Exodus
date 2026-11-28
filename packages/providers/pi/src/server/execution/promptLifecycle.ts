import {
  ProviderDriverKind,
  type MessageId,
  type ProviderTurnId,
} from "@exodus/contracts/protocol/identity";
import type { ChatAttachment } from "@exodus/contracts/content";
import type {
  ProviderAdapterV2SteerClear,
  ProviderAdapterV2TurnInput,
} from "@exodus/provider-core/server/ProviderAdapter";
import type { ProviderHost } from "@exodus/provider-core/server/ProviderHost";
import { providerMessageTextWithAttachmentPaths } from "@exodus/provider-core/server/attachmentPrompt";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

import { piPromptContext } from "../protocol/commands.ts";
import type { PiRpcRecord } from "../protocol/rpc.ts";
import type { PiTurnProjectionContext, PiTurnProjectionTarget } from "./streamProjection.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");

export interface PiPromptSend {
  readonly providerTurnId: ProviderTurnId;
  readonly kind: "turn_start" | "steer";
  readonly record: PiRpcRecord;
  readonly messageId?: MessageId;
  readonly assemblyId?: string;
}

// The adapter serializes access to this queue with its session event permit.
export class PiCompactionPromptQueue {
  private active = false;
  private readonly held: PiPromptSend[] = [];
  private rejectedCount = 0;

  get compacting() {
    return this.active;
  }

  start() {
    this.active = true;
  }

  hold(prompt: PiPromptSend) {
    if (!this.active) return false;
    this.held.push(prompt);
    return true;
  }

  holdRejected(prompt: PiPromptSend) {
    // These prompts reached Pi before it announced compaction.
    this.held.splice(this.rejectedCount++, 0, prompt);
  }

  end(clearingTurnId: ProviderTurnId | undefined) {
    this.active = false;
    this.rejectedCount = 0;
    return this.drain((prompt) => prompt.providerTurnId !== clearingTurnId);
  }

  private drain(matches: (prompt: PiPromptSend) => boolean) {
    const drained: PiPromptSend[] = [];
    for (const prompt of this.held.splice(0)) {
      (matches(prompt) ? drained : this.held).push(prompt);
    }
    return drained;
  }

  clear = Effect.fn("PiCompactionPromptQueue.clear")(function* (
    this: PiCompactionPromptQueue,
    turnId: ProviderTurnId,
    native: ProviderAdapterV2SteerClear,
    finish: (assemblyId: string | undefined) => Effect.Effect<void>,
  ) {
    const held = this.drain((prompt) => prompt.providerTurnId === turnId);
    this.rejectedCount = 0;
    yield* Effect.forEach(held, (prompt) => finish(prompt.assemblyId), { discard: true });
    if (native.status === "unknown") return native;
    // Native inputs reached Pi before the compaction-held inputs.
    const locallyHeldSteers = held.flatMap(({ messageId }) =>
      messageId === undefined ? [] : [messageId],
    );
    return { ...native, unreadMessageIds: [...native.unreadMessageIds, ...locallyHeldSteers] };
  });
}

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
  status: "pending" | "completed",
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
