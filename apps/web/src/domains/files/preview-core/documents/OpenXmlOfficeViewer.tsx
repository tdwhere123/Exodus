import type { OfficePreviewKind } from "@exodus/shared/filePreview";
import { msg, T, useGT } from "gt-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { FileSurfaceLoading } from "~/domains/files/preview-core/fileSurfaceChrome";
import {
  previewErrorText,
  previewFailureText,
} from "~/domains/files/preview-core/state/previewFailureMessages";
import { m } from "~/i18n/messages";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { OFFICE_PREVIEW_MAX_BYTES, type OfficeWorkerResult } from "./officePreviewProtocol";
import { readOfficeFile } from "./readBoundedDocument";

const DocxHtmlPreview = lazy(() => import("./openxml/DocxHtmlPreview"));
const XlsxTablePreview = lazy(() => import("./openxml/XlsxTablePreview"));
const PptxDeckPreview = lazy(() => import("./openxml/PptxDeckPreview"));

type OpenXmlResult = Extract<OfficeWorkerResult, { type: "docx" | "xlsx" | "pptx" }>;

export default function OpenXmlOfficeViewer(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;
  readonly sizeBytes?: number;
}) {
  const gt = useGT();
  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<OpenXmlResult>();
  const [fileSize, setFileSize] = useState(props.sizeBytes);
  const [sheetPages, setSheetPages] = useState(() => new Map<string, string[][]>());
  const pendingPages = useRef(new Set<string>());
  const workerRef = useRef<Worker | null>(null);
  const fail = useStableCallback((cause: unknown) =>
    setError(previewErrorText(cause, m(msg("Could not render this Office document.")))),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Own the Open XML fetch, worker lifecycle, and timeout for this source and release them on cleanup.
  useEffect(() => {
    if ((props.sizeBytes ?? 0) > OFFICE_PREVIEW_MAX_BYTES) {
      // Metadata bounds are checked before fetching or starting an engine.
      // oxlint-disable-next-line react/set-state-in-effect
      setError(m(msg("Preview limited to files under 50 MB.")));
      return;
    }
    const controller = new AbortController();
    const worker = new Worker(new URL("./officePreview.worker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;
    const failure = (cause: unknown) => {
      if (!controller.signal.aborted) fail(cause);
      controller.abort();
      worker.terminate();
    };
    const timer = setTimeout(
      () =>
        failure(
          new Error(m(msg("This document took too long to preview. Open it in another app."))),
        ),
      30_000,
    );
    worker.addEventListener("error", () =>
      failure(new Error(m(msg("Could not load the Office viewer.")))),
    );
    worker.addEventListener("messageerror", () =>
      failure(new Error(m(msg("Could not read the Office viewer response.")))),
    );
    worker.addEventListener("message", (event: MessageEvent<OfficeWorkerResult>) => {
      if (controller.signal.aborted) return;
      const result = event.data;
      if (result.type === "error") {
        clearTimeout(timer);
        failure(new Error(previewFailureText(result)));
      } else if (result.type === "docx" || result.type === "pptx") {
        clearTimeout(timer);
        setPrepared(result);
        worker.terminate();
      } else if (result.type === "xlsx") {
        clearTimeout(timer);
        setPrepared(result);
      } else if (result.type === "sheet-page") {
        const key = `${result.sheet}:${result.index}`;
        pendingPages.current.delete(key);
        setSheetPages((old) => {
          const next = new Map(old);
          next.set(key, result.rows);
          if (next.size > 12) next.delete(next.keys().next().value!);
          return next;
        });
      }
    });
    void readOfficeFile(props.src, controller.signal, OFFICE_PREVIEW_MAX_BYTES)
      .then((bytes) => {
        if (!controller.signal.aborted) {
          setFileSize(bytes.byteLength);
          worker.postMessage({ type: "open", kind: props.kind, bytes }, [bytes]);
        }
      })
      .catch(failure);
    return () => {
      controller.abort();
      worker.terminate();
      workerRef.current = null;
      clearTimeout(timer);
    };
  }, [props.src, props.kind, props.sizeBytes, fail]);

  if (error) {
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-sm font-medium">
          <T>No preview for this file</T>
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          {gt("{error} Save it or open it in another app.", { error })}
        </p>
      </div>
    );
  }

  if (!prepared) return <FileSurfaceLoading />;

  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      {prepared.type === "docx" ? (
        <DocxHtmlPreview
          html={prepared.html}
          name={props.name}
          truncated={prepared.truncated}
          sizeBytes={fileSize}
        />
      ) : prepared.type === "xlsx" ? (
        <XlsxTablePreview
          name={props.name}
          sheets={prepared.sheets}
          sizeBytes={fileSize}
          getRows={(sheetIndex, pageIndex) =>
            pageIndex === 0
              ? prepared.sheets[sheetIndex]?.rows
              : sheetPages.get(`${sheetIndex}:${pageIndex}`)
          }
          loadPage={(sheetIndex, pageIndex) => {
            const key = `${sheetIndex}:${pageIndex}`;
            if (pendingPages.current.has(key)) return;
            pendingPages.current.add(key);
            workerRef.current?.postMessage({
              type: "sheet-page",
              sheet: sheetIndex,
              index: pageIndex,
            });
          }}
        />
      ) : (
        <PptxDeckPreview
          width={prepared.width}
          height={prepared.height}
          slides={prepared.slides}
          truncated={prepared.truncated}
          sizeBytes={fileSize}
        />
      )}
    </Suspense>
  );
}
