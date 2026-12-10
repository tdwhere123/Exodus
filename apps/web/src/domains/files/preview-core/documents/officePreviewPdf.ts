import { OFFICE_PREVIEW_MAX_BYTES } from "./officePreviewProtocol";

export type OfficePdfFailureReason = "unsupported_tool" | "unavailable";

export type OfficePdfFetchOutcome =
  | { readonly ok: true; readonly blobUrl: string }
  | { readonly ok: false; readonly reason: OfficePdfFailureReason };

/** Build `?render=pdf` URL for HTTP(S) or root-relative assets; skip `blob:`/`data:` URLs. */
export function buildOfficePreviewPdfUrl(src: string): string | null {
  const trimmed = src.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return null;
    const syntheticBase = "https://office-preview.invalid";
    if (!URL.canParse(trimmed, syntheticBase)) return null;
    const url = new URL(trimmed, syntheticBase);
    if (url.origin !== syntheticBase) return null;
    url.searchParams.set("render", "pdf");
    return `${url.pathname}${url.search}${url.hash}`;
  }

  if (!URL.canParse(trimmed)) return null;
  const url = new URL(trimmed);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.searchParams.set("render", "pdf");
  return url.toString();
}

export async function fetchOfficePreviewPdf(
  pdfUrl: string,
  signal: AbortSignal,
): Promise<OfficePdfFetchOutcome> {
  const response = await fetch(pdfUrl, { signal }).catch(() => null);
  if (!response || signal.aborted) {
    return { ok: false, reason: "unavailable" };
  }
  if (response.status === 501) {
    const payload: unknown = await response.json().catch(() => null);
    const code =
      payload !== null &&
      typeof payload === "object" &&
      "code" in payload &&
      typeof payload.code === "string"
        ? payload.code
        : undefined;
    return {
      ok: false,
      reason:
        code === undefined || code === "UNSUPPORTED_TOOL" ? "unsupported_tool" : "unavailable",
    };
  }
  if (!response.ok) {
    return { ok: false, reason: "unavailable" };
  }
  const contentType =
    response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/pdf") {
    return { ok: false, reason: "unavailable" };
  }
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null && Number(contentLengthHeader) > OFFICE_PREVIEW_MAX_BYTES) {
    return { ok: false, reason: "unavailable" };
  }
  const bytes = await response.arrayBuffer().catch(() => null);
  if (
    !bytes ||
    bytes.byteLength === 0 ||
    bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES ||
    signal.aborted
  ) {
    return { ok: false, reason: "unavailable" };
  }
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  if (signal.aborted) {
    URL.revokeObjectURL(blobUrl);
    return { ok: false, reason: "unavailable" };
  }
  return { ok: true, blobUrl };
}
