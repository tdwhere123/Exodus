import { thrownErrorMessage } from "@exodus/client-runtime/host/diagnostics";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@exodus/contracts/content";
import type {
  DesktopBridge,
  DesktopPendingSnapShot,
  DesktopSnapShotEvent,
} from "@exodus/contracts/host";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import {
  defaultInteractionTargetStore,
  type DraftAttachmentRef,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import {
  dispatchSnapShotComposerFocus,
  getDesktopSnapShotBridge,
} from "~/host/desktop/desktopSnapShot";
import { playSnapShotSound } from "~/host/desktop/snapShotSound";
import { m } from "~/i18n/messages";
import { getClientSettings, useClientSettings } from "~/environments/settings/clientSettings";
import { toastManager } from "~/ui/layout/toast";

const CHAT_ATTACHMENT_ID_MAX_CHARS = 128;

export type SnapShotDeliveryResult =
  | { readonly status: "attached"; readonly conversationId: ConversationId; readonly id: string }
  | { readonly status: "copied" }
  | { readonly status: "no-target" };

function toChatAttachmentId(rawId: string): string {
  const sanitized = rawId
    .trim()
    .replace(/[^a-z0-9_-]/gi, "-")
    .slice(0, CHAT_ATTACHMENT_ID_MAX_CHARS);
  return sanitized.length > 0 ? sanitized : "snapshot";
}

async function copyImageToClipboard(file: File): Promise<boolean> {
  if (
    typeof ClipboardItem === "undefined" ||
    typeof navigator === "undefined" ||
    typeof navigator.clipboard?.write !== "function"
  ) {
    return false;
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ [file.type || "image/png"]: file })]);
    return true;
  } catch {
    return false;
  }
}

export async function deliverSnapShot(
  bridge: DesktopBridge,
  item: DesktopPendingSnapShot,
  store: InteractionTargetStore = defaultInteractionTargetStore,
): Promise<SnapShotDeliveryResult> {
  const capture = await bridge.readSnapShot(item.id);
  const { compressImageToByteLimit, dataUrlToFile } = await import("~/assets/imageCompression");
  const original = dataUrlToFile(capture.dataUrl, capture.name, capture.mimeType);
  const compressed = await compressImageToByteLimit(original, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
  if (!compressed.ok) {
    throw new Error(m(msg("The captured window is too large to attach.")));
  }
  const file = compressed.file;
  const activeTarget = store.getActiveTarget();

  if (!activeTarget) {
    const copied = await copyImageToClipboard(file);
    await bridge.acknowledgeSnapShot(capture.id);
    toastManager.add({
      type: "info",
      title: copied
        ? m(msg("Snapshot copied to clipboard"))
        : m(msg("Open a conversation to attach snapshots")),
      description: copied
        ? m(msg("Open a conversation to attach snapshots automatically."))
        : m(msg("Select a conversation, then capture the window again.")),
      data: { actionLayout: "stacked-end" },
    });
    return copied ? { status: "copied" } : { status: "no-target" };
  }

  const conversationId = activeTarget.conversationId;
  const attachmentId = toChatAttachmentId(capture.id);
  const existingAttachments = store.getDraft(conversationId)?.attachments ?? [];
  const alreadyAttached = existingAttachments.some(({ id }) => id === attachmentId);
  if (!alreadyAttached && existingAttachments.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    throw new Error(m(msg("Remove an attachment, then try this capture again.")));
  }

  const attachment: DraftAttachmentRef = {
    id: attachmentId,
    name: file.name.trim() || "snapshot.png",
    mimeType: (file.type || capture.mimeType || "image/png").trim(),
    sizeBytes: file.size,
  };
  store.addDraftAttachment(conversationId, attachment);
  await bridge.acknowledgeSnapShot(capture.id);
  dispatchSnapShotComposerFocus();
  return { status: "attached", conversationId, id: attachment.id };
}

export function SnapShotCoordinator() {
  const captureSound = useClientSettings((settings) =>
    settings.snapShotPlaySound ? settings.snapShotSound : null,
  );
  const enabled = useClientSettings((settings) => settings.snapShotEnabled);
  const drainingRef = useRef<Promise<void> | null>(null);
  const rerunRequestedRef = useRef(false);
  const soundedCaptureIdsRef = useRef(new Set<string>());
  const reportedDeliveryFailuresRef = useRef(new Set<string>());

  const playCaptureSound = (id: string) => {
    if (!captureSound || soundedCaptureIdsRef.current.has(id)) return;
    soundedCaptureIdsRef.current.add(id);
    try {
      playSnapShotSound(captureSound);
    } catch {}
  };

  const reportDeliveryFailureOnce = (id: string, error: unknown) => {
    if (!getClientSettings().snapShotEnabled) return;
    if (reportedDeliveryFailuresRef.current.has(id)) return;
    reportedDeliveryFailuresRef.current.add(id);
    toastManager.add({
      type: "error",
      title: m(msg("Snapshot failed")),
      description: m(
        msg("Capture {id}: {error}", {
          id,
          error: thrownErrorMessage(error, m) ?? m(msg("Try the capture again.")),
        }),
      ),
      data: { actionLayout: "stacked-end" },
    });
  };

  const drain = async () => {
    if (!getClientSettings().snapShotEnabled) return;
    const bridge = getDesktopSnapShotBridge();
    if (!bridge) return;
    if (drainingRef.current) {
      rerunRequestedRef.current = true;
      return drainingRef.current;
    }

    const operation = (async () => {
      do {
        rerunRequestedRef.current = false;
        const pending = await bridge.listPendingSnapShots();
        for (const item of pending) {
          if (!getClientSettings().snapShotEnabled) return;
          playCaptureSound(item.id);
          try {
            await deliverSnapShot(bridge, item, defaultInteractionTargetStore);
            soundedCaptureIdsRef.current.delete(item.id);
            reportedDeliveryFailuresRef.current.delete(item.id);
          } catch (error) {
            await bridge.dismissSnapShotAnimation(item.id).catch(() => undefined);
            reportDeliveryFailureOnce(item.id, error);
          }
        }
      } while (rerunRequestedRef.current && getClientSettings().snapShotEnabled);
    })()
      .catch((error: unknown) => {
        if (!getClientSettings().snapShotEnabled) return;
        toastManager.add({
          type: "error",
          title: m(msg("Snapshot failed")),
          description: thrownErrorMessage(error, m) ?? m(msg("Try the capture again.")),
          data: { actionLayout: "stacked-end" },
        });
      })
      .finally(() => {
        drainingRef.current = null;
      });
    drainingRef.current = operation;
    return operation;
  };

  const drainPending = useEffectEvent(() => drain());
  const handleSnapShotEvent = useEffectEvent(
    (bridge: DesktopBridge, event: DesktopSnapShotEvent) => {
      if (!getClientSettings().snapShotEnabled) return;
      switch (event.type) {
        case "requested":
          return;
        case "started":
          playCaptureSound(event.id);
          return;
        case "ready":
          void drain();
          return;
        case "failed": {
          if (event.id) {
            soundedCaptureIdsRef.current.delete(event.id);
            void bridge.dismissSnapShotAnimation(event.id).catch(() => undefined);
          } else {
            soundedCaptureIdsRef.current.clear();
          }
          void bridge.getSnapShotState().then((state) => {
            if (!getClientSettings().snapShotEnabled) return;
            toastManager.add({
              type: "error",
              title: m(msg("Snapshot failed")),
              description: state.message ?? m(msg("Try the capture again.")),
              data: { actionLayout: "stacked-end" },
            });
          });
          return;
        }
        case "shortcut-changed":
          return;
      }
    },
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to SnapShot events from the desktop bridge and drains pending ones while enabled
  useEffect(() => {
    const bridge = getDesktopSnapShotBridge();
    if (!bridge || !enabled) return;
    void Promise.resolve(drainingRef.current).then(() => drainPending());
    return bridge.onSnapShotEvent((event) => handleSnapShotEvent(bridge, event));
  }, [enabled]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- drains pending SnapShot captures when the window regains focus or becomes visible
  useEffect(() => {
    const drainOnFocus = () => void drainPending();
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void drainPending();
    };
    window.addEventListener("focus", drainOnFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", drainOnFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  return null;
}
