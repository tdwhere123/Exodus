import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { stackedThreadToast, toastManager } from "~/ui/layout/toast";

import type { MarkdownHostValue } from "./markdownHostContext";
import { markdownImageGallery, type ConversationImagePreview } from "./markdownImageGallery";

/** Opens media a message links to, in the host's viewer or a local preview scoped to its thread. */
export function useMarkdownMediaPreview({
  host,
  cwd,
  imageBaseDir,
  threadRef,
  explicitEnvironmentId,
  onImageExpand,
  markdownRef,
}: {
  readonly host: MarkdownHostValue | null;
  readonly cwd: string | undefined;
  readonly imageBaseDir: string | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly onImageExpand: ((preview: ConversationImagePreview) => void) | undefined;
  readonly markdownRef: RefObject<HTMLElement | null>;
}) {
  const gt = useGT();
  const latestGtRef = useRef(gt);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps async error toast translator fresh without invalidating stabilized markdown renderer context
  useEffect(() => {
    latestGtRef.current = gt;
  });
  const mediaRequestId = useRef(0);
  const environmentId = threadRef?.environmentId ?? explicitEnvironmentId ?? null;
  const mediaScopeKey = [
    threadRef?.environmentId,
    threadRef?.threadId,
    explicitEnvironmentId,
    cwd,
    imageBaseDir,
  ].join("\u0000");
  // Hide requests from an old scope even if they resolve before effect cleanup.
  const [localMedia, setLocalMedia] = useState<{
    scope: string;
    preview: ConversationImagePreview;
  } | null>(null);
  const localMediaPreview = localMedia?.scope === mediaScopeKey ? localMedia.preview : null;
  const closeLocalMediaPreview = () => setLocalMedia(null);
  const [mediaScope, setMediaScope] = useState(mediaScopeKey);
  if (mediaScope !== mediaScopeKey) {
    setMediaScope(mediaScopeKey);
    setLocalMedia(null);
  }
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- layout cleanup invalidates media requests still loading for the old scope before paint
  useLayoutEffect(
    () => () => {
      mediaRequestId.current += 1;
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Leaving the scope invalidates media requests still loading for it.
    [mediaScopeKey],
  );

  const expandMedia =
    onImageExpand ??
    ((preview: ConversationImagePreview) => setLocalMedia({ scope: mediaScopeKey, preview }));

  const openMarkdownMedia = (
    source: string,
    resolvedFilePath?: string,
    clickedImage?: HTMLImageElement | null,
  ) => {
    if (!host?.resolveMediaPreview) return;
    const requestId = ++mediaRequestId.current;
    void host.resolveMediaPreview({ source, resolvedFilePath, cwd, threadRef, environmentId }).then(
      (preview) => {
        if (!preview || mediaRequestId.current !== requestId) return;
        const selected = preview.images[preview.index];
        expandMedia(
          selected && selected.type !== "video" && markdownRef.current
            ? markdownImageGallery(clickedImage ?? markdownRef.current, selected)
            : preview,
        );
      },
      (error: unknown) => {
        if (mediaRequestId.current !== requestId) return;
        const description =
          host.formatMediaUnavailableError?.(error, environmentId) ??
          (error instanceof Error && error.message.trim().length > 0 ? error.message : undefined);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: latestGtRef.current("Unable to open media"),
            ...(description ? { description } : {}),
          }),
        );
      },
    );
  };

  return {
    environmentId,
    mediaScopeKey,
    localMediaPreview,
    closeLocalMediaPreview,
    expandMedia,
    openMarkdownMedia,
  };
}
