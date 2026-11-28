import type { RenderPreviewMarkdown } from "../previewRenderers";
import type { OfficePreviewKind } from "@exodus/shared/filePreview";
import { lazy, Suspense } from "react";

import { FileSurfaceLoading } from "~/domains/files/preview-core/fileSurfaceChrome";

const OfficeViewer = lazy(() => import("./OfficeViewer"));

export function OfficeFilePreview(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: OfficePreviewKind;
  readonly sizeBytes?: number;
  readonly renderMarkdown?: RenderPreviewMarkdown;
}) {
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <OfficeViewer key={JSON.stringify([props.src, props.kind, props.sizeBytes])} {...props} />
    </Suspense>
  );
}
