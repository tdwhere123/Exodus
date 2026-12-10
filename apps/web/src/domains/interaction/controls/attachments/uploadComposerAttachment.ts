import {
  createAttachmentEnvironmentAtoms,
  resolveAssetUrl,
  runAttachmentUploadCycle,
} from "@exodus/client-runtime/content";
import { runAtomCommand } from "@exodus/client-runtime/transport/rpc";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readEnvironmentScope, readPreparedConnection } from "~/environments/access";

import type { DraftAttachmentRef } from "../../target/interactionTargetTypes";

const commands = createAttachmentEnvironmentAtoms(connectionAtomRuntime);

const postAttachmentBytes = Effect.fn("uploadComposerAttachment.transport")(function* (
  url: string,
  bytes: Uint8Array,
  mimeType: string,
) {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const request = HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyUint8Array(bytes, mimeType),
  );
  yield* client.execute(request);
});

export async function uploadComposerAttachment(
  environmentId: EnvironmentId,
  { name, mimeType, sizeBytes }: DraftAttachmentRef,
  file: File,
): Promise<ChatAttachmentId> {
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    throw new Error("attachment_upload_access_denied");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const imageMime = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find((type) => type === mimeType);
  const result = await Effect.runPromise(
    runAttachmentUploadCycle({
      registry: appAtomRegistry,
      createUploadUrl: commands.createUploadUrl,
      remove: commands.remove,
      environmentId,
      upload:
        imageMime === undefined
          ? { type: "file", name, mimeType, sizeBytes }
          : { type: "image", name, mimeType: imageMime, sizeBytes },
      resolveUploadUrl: (relativeUrl) => {
        if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return null;
        const connection = readPreparedConnection(environmentId);
        return connection === null ? null : resolveAssetUrl(connection.httpBaseUrl, relativeUrl);
      },
      transport: (url) =>
        postAttachmentBytes(url, bytes, mimeType).pipe(Effect.provide(FetchHttpClient.layer)),
    }),
  );
  if (result.status === "uploaded") return ChatAttachmentId.make(result.attachmentId);
  if (result.attachmentId !== null) {
    void runAtomCommand(
      appAtomRegistry,
      commands.remove,
      { environmentId, input: { attachmentId: result.attachmentId } },
      { reportFailure: false, reportDefect: false },
    );
  }
  throw result.error;
}
