import type { RenderExpandedImage, RenderMermaid } from "../previewRenderers";
import { lazy, Suspense } from "react";

import { FileSurfaceLoading } from "~/domains/files/preview-core/fileSurfaceChrome";

const MermaidViewer = lazy(() => import("./MermaidViewer"));

export function MermaidFilePreview(props: {
  readonly text: string;
  readonly renderExpandedImage: RenderExpandedImage;
  readonly renderMermaid: RenderMermaid;
}) {
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <MermaidViewer key={props.text} {...props} />
    </Suspense>
  );
}
