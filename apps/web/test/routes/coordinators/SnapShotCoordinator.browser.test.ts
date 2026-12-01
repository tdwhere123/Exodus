import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@exodus/contracts/content";
import type { DesktopBridge } from "@exodus/contracts/host";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import * as imageCompression from "~/assets/imageCompression";
import { deliverSnapShot } from "~/routes/-coordinators/SnapShotCoordinator";

vi.mock(import("~/assets/imageCompression"), { spy: true });

const capture = {
  id: "12345678-1234-1234-1234-123456789abc",
  name: "window.png",
  mimeType: "image/png" as const,
  sizeBytes: 3,
  dataUrl: "data:image/png;base64,AQID",
  source: {
    kind: "snap-shot" as const,
    capturedAt: "2026-09-01T00:00:00.000Z",
    appName: "Editor",
    windowTitle: "main.ts",
  },
};

function makeBridge(readSnapShot: () => Promise<typeof capture> = async () => capture) {
  const acknowledgeSnapShot = vi.fn(async () => undefined);
  const bridge = { readSnapShot, acknowledgeSnapShot } as unknown as DesktopBridge;
  return { bridge, acknowledgeSnapShot };
}

describe("SnapShotCoordinator delivery", () => {
  it("attaches a captured snapshot to the active conversation draft and acknowledges it", async () => {
    const store = createInteractionTargetStore({ storage: null });
    const conversationId = ConversationId.make("main-assistant");
    store.setExplicitTarget({ conversationId }, "user-select");

    const { bridge, acknowledgeSnapShot } = makeBridge();
    const result = await deliverSnapShot(bridge, capture, store);

    expect(result).toEqual({
      status: "attached",
      conversationId,
      id: capture.id,
    });
    expect(store.getDraft(conversationId)?.attachments).toEqual([
      {
        id: capture.id,
        name: "window.png",
        mimeType: "image/png",
        sizeBytes: 3,
      },
    ]);
    expect(acknowledgeSnapShot).toHaveBeenCalledExactlyOnceWith(capture.id);
  });

  it("handles captures gracefully when no conversation is active", async () => {
    const store = createInteractionTargetStore({ storage: null });
    const { bridge, acknowledgeSnapShot } = makeBridge();

    const result = await deliverSnapShot(bridge, capture, store);

    expect(["copied", "no-target"]).toContain(result.status);
    expect(acknowledgeSnapShot).toHaveBeenCalledExactlyOnceWith(capture.id);
  });

  it("rejects without acknowledging when the draft is already at the attachment limit", async () => {
    const store = createInteractionTargetStore({ storage: null });
    const conversationId = ConversationId.make("full-conversation");
    store.setExplicitTarget({ conversationId }, "user-select");
    for (let index = 0; index < PROVIDER_SEND_TURN_MAX_ATTACHMENTS; index += 1) {
      store.addDraftAttachment(conversationId, {
        id: `existing-${index}`,
        name: `file-${index}.png`,
        mimeType: "image/png",
        sizeBytes: 1,
      });
    }

    const { bridge, acknowledgeSnapShot } = makeBridge();
    await expect(deliverSnapShot(bridge, capture, store)).rejects.toThrow(
      "Remove an attachment, then try this capture again.",
    );
    expect(acknowledgeSnapShot).not.toHaveBeenCalled();
  });

  it("rejects without acknowledging when image compression fails", async () => {
    const store = createInteractionTargetStore({ storage: null });
    const conversationId = ConversationId.make("oversized-conversation");
    store.setExplicitTarget({ conversationId }, "user-select");
    const spy = vi
      .spyOn(imageCompression, "compressImageToByteLimit")
      .mockResolvedValueOnce({ ok: false } as never);
    try {
      const { bridge, acknowledgeSnapShot } = makeBridge();
      await expect(deliverSnapShot(bridge, capture, store)).rejects.toThrow(
        "The captured window is too large to attach.",
      );
      expect(acknowledgeSnapShot).not.toHaveBeenCalled();
      expect(store.getDraft(conversationId)).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});
