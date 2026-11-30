import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import {
  createDefaultQueueState,
  resolveComposerSubmitEligibility,
} from "~/domains/interaction/composer/composerSendState";
import type { ComposerDispatchHandler } from "~/domains/interaction/composer/composerTypes";
import {
  executeComposerSend,
  getComposerSendScope,
  retryComposerSend,
} from "~/domains/interaction/send/composerSubmission";
import {
  resolveComposerAttachments,
  stageComposerFiles,
  uploadComposerDraftAttachment,
} from "~/domains/interaction/controls/attachments/composerAttachments";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { CONV_MAIN, MAIN_TARGET, REQ_1 } from "./composer.test-fixtures";

it("retains bytes after a failed upload and sends only the host ID after retry succeeds", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const environmentId = EnvironmentId.make("attachment-host");
  const file = new File(["hello"], "notes.txt", { type: "text/plain" });
  const first = Promise.withResolvers<string>();
  const uploadTarget = {
    environmentId,
    upload: vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce("host-attachment-id"),
  };
  const attachmentDraft = { conversationId: CONV_MAIN, store, uploadTarget };
  const dispatchEnvelope = vi
    .fn<ComposerDispatchHandler>()
    .mockResolvedValueOnce({ kind: "unknown", accepted: false })
    .mockResolvedValueOnce({ kind: "accepted_running", accepted: true });
  const queueState = createDefaultQueueState(MAIN_TARGET);
  const submit = () =>
    executeComposerSend({
      target: MAIN_TARGET,
      requestId: REQ_1,
      store,
      environmentId,
      queueState,
      dispatchEnvelope,
    });
  const eligible = () => {
    const draft = store.getDraft(CONV_MAIN);
    const uploads = store.getDraftAttachmentUploads();
    return resolveComposerSubmitEligibility({
      target: MAIN_TARGET,
      draft,
      queueState,
      sendPhase: "idle",
      attachmentsReady:
        resolveComposerAttachments(draft?.attachments ?? [], uploads, environmentId) !== null,
    }).canSubmit;
  };

  const staging = stageComposerFiles({ ...attachmentDraft, files: [file] });
  const [local] = store.getDraft(CONV_MAIN)!.attachments;
  if (local === undefined) throw new Error("Missing staged attachment");
  expect(store.getDraftAttachmentUploads().get(local.id)).toMatchObject({ status: "uploading" });
  expect(eligible()).toBe(false);
  expect(await submit()).toMatchObject({ status: "error", reason: "attachment_upload_required" });
  expect(dispatchEnvelope).not.toHaveBeenCalled();

  first.reject(new Error("Upload interrupted"));
  await staging;
  expect(store.getDraft(CONV_MAIN)?.attachments).toEqual([local]);
  const failed = store.getDraftAttachmentUploads().get(local.id);
  expect(failed).toEqual({ status: "failed", file, reason: "upload" });
  expect(failed?.file).toBe(file);
  expect(eligible()).toBe(false);
  expect(await submit()).toMatchObject({ status: "error", reason: "attachment_upload_required" });
  expect(dispatchEnvelope).not.toHaveBeenCalled();

  await uploadComposerDraftAttachment(attachmentDraft, local.id);
  expect(uploadTarget.upload).toHaveBeenNthCalledWith(2, local, file);
  expect(eligible()).toBe(true);
  expect(store.getDraftAttachmentUploads().get(local.id)?.file).toBe(file);
  await submit();
  expect(dispatchEnvelope).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      command: "main.send",
      payload: expect.objectContaining({
        attachments: [
          {
            id: "host-attachment-id",
            type: "file",
            name: "notes.txt",
            mimeType: "text/plain",
            sizeBytes: 5,
          },
        ],
      }),
    }),
  );
  expect(store.getDraft(CONV_MAIN)?.attachments).toEqual([local]);
  expect(store.getDraftAttachmentUploads().get(local.id)?.file).toBe(file);
  await retryComposerSend(store, getComposerSendScope(environmentId, CONV_MAIN), dispatchEnvelope);
  expect(dispatchEnvelope.mock.calls[1]?.[0]).toEqual(dispatchEnvelope.mock.calls[0]?.[0]);
  expect(store.getDraft(CONV_MAIN)).toBeUndefined();
  expect(store.getDraftAttachmentUploads().has(local.id)).toBe(false);
});

it("marks staged files unavailable without an environment and blocks legacy local-only draft IDs", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const file = new File(["hello"], "notes.txt", { type: "text/plain" });
  await stageComposerFiles({
    conversationId: CONV_MAIN,
    store,
    files: [file],
    uploadTarget: undefined,
  });
  const [staged] = store.getDraft(CONV_MAIN)!.attachments;
  if (staged === undefined) throw new Error("Missing staged attachment");
  expect(store.getDraftAttachmentUploads().get(staged.id)).toEqual({
    status: "failed",
    file,
    reason: "unavailable",
  });
  store.addDraftAttachment(CONV_MAIN, { ...staged, id: "legacy-local-id" });
  const dispatchEnvelope = vi.fn();
  expect(
    await executeComposerSend({
      target: MAIN_TARGET,
      store,
      environmentId: null,
      requestId: REQ_1,
      queueState: createDefaultQueueState(MAIN_TARGET),
      dispatchEnvelope,
    }),
  ).toMatchObject({ status: "error", reason: "attachment_upload_required" });
  expect(dispatchEnvelope).not.toHaveBeenCalled();
});
