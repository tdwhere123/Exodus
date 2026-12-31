import type { ChatAttachment } from "@exodus/contracts/content";
import type {
  AgentRuntimeSteerClear,
  ExecutionPermitContextAssembly,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { ProviderHost } from "@exodus/provider-core/server/ProviderHost";
import { providerMessageTextWithAttachmentPaths } from "@exodus/provider-core/server/attachmentPrompt";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

import { piPromptContext } from "../protocol/commands.ts";
import type { PiRpcRecord } from "../protocol/rpc.ts";

export interface PiPromptSend {
  readonly turnId: string;
  readonly kind: "turn_start" | "steer";
  readonly record: PiRpcRecord;
  readonly messageId?: string;
  readonly assemblyId?: string;
}

export class PiCompactionPromptQueue {
  private active = false;
  private readonly held: PiPromptSend[] = [];
  private rejectedCount = 0;

  get compacting(): boolean {
    return this.active;
  }

  start(): void {
    this.active = true;
  }

  hold(prompt: PiPromptSend): boolean {
    if (!this.active) return false;
    this.held.push(prompt);
    return true;
  }

  holdRejected(prompt: PiPromptSend): void {
    this.held.splice(this.rejectedCount++, 0, prompt);
  }

  end(clearingTurnId?: string): PiPromptSend[] {
    this.active = false;
    this.rejectedCount = 0;
    return this.drain((prompt) => prompt.turnId !== clearingTurnId);
  }

  drain(matches: (prompt: PiPromptSend) => boolean): PiPromptSend[] {
    const drained: PiPromptSend[] = [];
    for (const prompt of this.held.splice(0)) {
      (matches(prompt) ? drained : this.held).push(prompt);
    }
    return drained;
  }

  clear = Effect.fn("PiCompactionPromptQueue.clear")(function* (
    this: PiCompactionPromptQueue,
    turnId: string,
    native: AgentRuntimeSteerClear<string>,
    finish: (assemblyId: string | undefined) => Effect.Effect<void>,
  ) {
    const held = this.drain((prompt) => prompt.turnId === turnId);
    this.rejectedCount = 0;
    yield* Effect.forEach(held, (prompt) => finish(prompt.assemblyId), { discard: true });
    if (native.status === "unknown")
      return { native, clearedAssemblyIds: held.map((p) => p.assemblyId) };
    const locallyHeldSteers = held.flatMap(({ messageId }) =>
      messageId === undefined ? [] : [messageId],
    );
    return {
      native: {
        status: "cleared" as const,
        unreadMessageIds: [...native.unreadMessageIds, ...locallyHeldSteers],
      },
      clearedAssemblyIds: held.map((p) => p.assemblyId),
    };
  });
}

export type PiPromptFiles = Pick<
  ProviderHost["Service"],
  "resolveAttachmentPath" | "resolveExtractedTextPath"
> &
  Partial<Pick<ProviderHost["Service"], "paths">>;

export const resolvePromptRecord = Effect.fnUntraced(function* (
  files: PiPromptFiles,
  fileSystem: FileSystem.FileSystem,
  input: {
    readonly text: string;
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
    readonly contextAssembly?: ExecutionPermitContextAssembly | undefined;
    readonly includeAssemblyId?: boolean | undefined;
  },
) {
  const prompt = piPromptContext(input.text, input.contextAssembly);
  const attachments = input.attachments ?? [];
  const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
  const message = yield* providerMessageTextWithAttachmentPaths({
    text: prompt.text,
    attachments,
    readDocumentAttachments: files.paths?.documentWorker !== undefined && !input.includeAssemblyId,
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
  return {
    type: "prompt",
    message,
    streamingBehavior: "steer",
    ...(input.includeAssemblyId && input.contextAssembly?.assemblyId !== undefined
      ? { assemblyId: input.contextAssembly.assemblyId }
      : {}),
    ...(prompt.exodusContext === undefined ? {} : { exodusContext: prompt.exodusContext }),
    ...(images.length === 0 ? {} : { images }),
  } satisfies PiRpcRecord;
});
