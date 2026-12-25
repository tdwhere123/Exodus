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
import { Button } from "~/ui/primitives/button";
import {
  buildOfficePreviewPdfUrl,
  fetchOfficePreviewPdf,
  type OfficePdfFailureReason,
} from "./officePreviewPdf";
import { OFFICE_PREVIEW_MAX_BYTES, type OfficeWorkerResult } from "./officePreviewProtocol";
import { readOfficeFile } from "./readBoundedDocument";

const DocxHtmlPreview = lazy(() => import("./openxml/DocxHtmlPreview"));
const XlsxTablePreview = lazy(() => import("./openxml/XlsxTablePreview"));
const PptxDeckPreview = lazy(() => import("./openxml/PptxDeckPreview"));
const PdfViewer = lazy(() => import("./pdf/PdfViewer"));

type OpenXmlResult = Extract<OfficeWorkerResult, { type: "docx" | "xlsx" | "pptx" }>;

type OpenXmlOfficeViewerProps = {
  readonly src: string;
  readonly name: string;
  readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;
  readonly sizeBytes?: number;
};

export default function OpenXmlOfficeViewer(props: OpenXmlOfficeViewerProps) {
  return (
    <OpenXmlOfficeViewerInner
      key={`${props.kind}:${props.src}:${props.sizeBytes ?? ""}`}
      {...props}
    />
  );
}

function OpenXmlOfficeViewerInner(props: OpenXmlOfficeViewerProps) {
  const gt = useGT();
  const pdfUrl = props.kind === "xlsx" ? null : buildOfficePreviewPdfUrl(props.src);
  const oversizedError =
    (props.sizeBytes ?? 0) > OFFICE_PREVIEW_MAX_BYTES
      ? m(msg("Preview limited to files under 50 MB."))
      : null;

  const [error, setError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<OpenXmlResult>();
  const [fileSize, setFileSize] = useState(props.sizeBytes);
  const [sheetPages, setSheetPages] = useState(() => new Map<string, string[][]>());
  const [viewMode, setViewMode] = useState<"pdf" | "offline">(() =>
    props.kind === "pptx" && pdfUrl !== null ? "pdf" : "offline",
  );
  const [offlineRequested, setOfflineRequested] = useState(
    () => props.kind !== "pptx" || pdfUrl === null,
  );
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [docxPdfLoading, setDocxPdfLoading] = useState(false);
  const [pdfUnavailableReason, setPdfUnavailableReason] = useState<OfficePdfFailureReason | null>(
    null,
  );

  const pendingPages = useRef(new Set<string>());
  const workerRef = useRef<Worker | null>(null);
  const pdfBlobUrlRef = useRef<string | null>(null);
  const docxControllerRef = useRef<AbortController | null>(null);
  const fail = useStableCallback((cause: unknown) =>
    setError(previewErrorText(cause, m(msg("Could not render this Office document.")))),
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Own the LibreOffice PDF preview fetch for PPTX and abort on unmount or failure fallback.
  useEffect(() => {
    if (oversizedError !== null || props.kind !== "pptx" || pdfUrl === null) return;
    const controller = new AbortController();
    void fetchOfficePreviewPdf(pdfUrl, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      if (outcome.ok) {
        pdfBlobUrlRef.current = outcome.blobUrl;
        setPdfBlobUrl(outcome.blobUrl);
      } else {
        setPdfUnavailableReason(outcome.reason);
        setOfflineRequested(true);
        setViewMode("offline");
      }
    });
    return () => {
      controller.abort();
    };
  }, [oversizedError, props.kind, pdfUrl]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Abort any in-flight DOCX PDF fetch and revoke created blob URLs on unmount.
  useEffect(
    () => () => {
      docxControllerRef.current?.abort();
      docxControllerRef.current = null;
      if (pdfBlobUrlRef.current !== null) {
        URL.revokeObjectURL(pdfBlobUrlRef.current);
        pdfBlobUrlRef.current = null;
      }
    },
    [],
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Own the Open XML fetch, worker lifecycle, and timeout for this source and release them on cleanup.
  useEffect(() => {
    if (oversizedError !== null || !offlineRequested) return;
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
  }, [oversizedError, offlineRequested, props.src, props.kind, fail]);

  const handleLoadDocxPdf = () => {
    if (pdfUrl === null || docxPdfLoading) return;
    if (pdfBlobUrl !== null) {
      setViewMode("pdf");
      return;
    }
    if (docxControllerRef.current !== null) return;
    const controller = new AbortController();
    docxControllerRef.current = controller;
    setDocxPdfLoading(true);
    setPdfUnavailableReason(null);
    void fetchOfficePreviewPdf(pdfUrl, controller.signal).then((outcome) => {
      if (docxControllerRef.current === controller) {
        docxControllerRef.current = null;
      }
      if (controller.signal.aborted) return;
      setDocxPdfLoading(false);
      if (outcome.ok) {
        pdfBlobUrlRef.current = outcome.blobUrl;
        setPdfBlobUrl(outcome.blobUrl);
        setViewMode("pdf");
      } else {
        setPdfUnavailableReason(outcome.reason);
      }
    });
  };

  const activeError = oversizedError ?? error;
  if (activeError) {
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-sm font-medium">
          <T>No preview for this file</T>
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-(color:--ex-text-muted)">
          {gt("{error} Save it or open it in another app.", { error: activeError })}
        </p>
      </div>
    );
  }

  if (viewMode === "pdf") {
    if (pdfBlobUrl === null) return <FileSurfaceLoading />;
    return (
      <Suspense fallback={<FileSurfaceLoading />}>
        <PdfViewer
          src={pdfBlobUrl}
          title={props.name}
          actions={
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => {
                if (props.kind === "pptx") setOfflineRequested(true);
                setViewMode("offline");
              }}
            >
              {props.kind === "pptx" ? <T>Slides & Notes</T> : <T>Fast text</T>}
            </Button>
          }
        />
      </Suspense>
    );
  }

  if (!prepared) return <FileSurfaceLoading />;

  const docxNotice =
    pdfUnavailableReason === "unsupported_tool" ? (
      <T>Install LibreOffice for original page layout.</T>
    ) : pdfUnavailableReason === "unavailable" ? (
      <T>Original page layout is unavailable right now.</T>
    ) : undefined;

  const docxActions =
    pdfUrl !== null && pdfUnavailableReason !== "unsupported_tool" ? (
      <Button
        type="button"
        variant="secondary"
        size="compact"
        disabled={docxPdfLoading}
        onClick={handleLoadDocxPdf}
      >
        {docxPdfLoading ? <T>Loading layout…</T> : <T>Original layout</T>}
      </Button>
    ) : undefined;

  const pptxNotice =
    pdfUnavailableReason === "unsupported_tool" ? (
      <T>Offline slide preview. Install LibreOffice for original slide layout.</T>
    ) : pdfUnavailableReason === "unavailable" ? (
      <T>Offline slide preview. Original slide layout is unavailable right now.</T>
    ) : undefined;

  const pptxActions =
    pdfBlobUrl !== null ? (
      <Button type="button" variant="secondary" size="compact" onClick={() => setViewMode("pdf")}>
        <T>Original layout</T>
      </Button>
    ) : undefined;

  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      {prepared.type === "docx" ? (
        <DocxHtmlPreview
          html={prepared.html}
          name={props.name}
          truncated={prepared.truncated}
          sizeBytes={fileSize}
          {...(docxActions !== undefined ? { actions: docxActions } : {})}
          {...(docxNotice !== undefined ? { notice: docxNotice } : {})}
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
          {...(pptxActions !== undefined ? { actions: pptxActions } : {})}
          {...(pptxNotice !== undefined ? { notice: pptxNotice } : {})}
        />
      )}
    </Suspense>
  );
}
