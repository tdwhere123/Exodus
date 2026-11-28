import type { RenderExpandedImage } from "../previewRenderers";
import { lazy, Suspense } from "react";

import { FileSurfaceLoading } from "~/domains/files/preview-core/fileSurfaceChrome";

const PreviewImageContent = lazy(() => import("./PreviewImageContent"));

export function PreviewImage(props: {
  readonly src: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly renderExpandedImage?: RenderExpandedImage;
  readonly onError?: () => void;
}) {
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <PreviewImageContent {...props} />
    </Suspense>
  );
}
