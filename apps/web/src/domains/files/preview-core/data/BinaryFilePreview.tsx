import type { RenderExpandedImage } from "../previewRenderers";
import { lazy, Suspense } from "react";

import { FileSurfaceLoading } from "~/domains/files/preview-core/fileSurfaceChrome";

const BinaryViewer = lazy(() => import("./BinaryViewer"));

export function BinaryFilePreview(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: "archive" | "sqlite";
  readonly renderExpandedImage?: RenderExpandedImage;
  readonly onRetry?: () => void;
}) {
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <BinaryViewer key={props.src} {...props} />
    </Suspense>
  );
}
