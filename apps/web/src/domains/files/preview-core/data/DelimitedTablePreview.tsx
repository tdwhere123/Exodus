import { lazy, Suspense } from "react";
import { FileSurfaceLoading } from "~/domains/files/preview-core/fileSurfaceChrome";

const LargeTextViewer = lazy(() => import("~/domains/files/preview-core/source/LargeTextViewer"));
export function DelimitedTablePreview(props: {
  readonly name: string;
  readonly text: string;
  readonly delimiter: "," | "\t";
}) {
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <LargeTextViewer key={props.name} {...props} />
    </Suspense>
  );
}
