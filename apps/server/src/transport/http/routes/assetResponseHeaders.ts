import { HTML_RENDER_RESPONSE_CSP } from "../../../content/artifact/documentPolicy.ts";

const SVG_CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const WORKSPACE_PREVIEW_CSP = "sandbox allow-scripts allow-forms allow-popups allow-downloads";
export const RESTRICTED_ASSET_CSP = "default-src 'none'; sandbox";

// Proxies may strip disposition; force document-capable downloads to octet-stream.
const DOWNLOAD_MIME_TYPE_PATTERN = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/;
const isSafeDownloadMimeType = (mimeType: string): boolean =>
  DOWNLOAD_MIME_TYPE_PATTERN.test(mimeType) &&
  !/(?:^text\/html$|\/xml(?:$|-)|\+xml$)/i.test(mimeType.trim().toLowerCase());
const isSafeInlineMediaMimeType = (mimeType: string): boolean =>
  DOWNLOAD_MIME_TYPE_PATTERN.test(mimeType) && /^(?:audio|video)\//i.test(mimeType);
const isSafeInlineDocumentMimeType = (mimeType: string): boolean =>
  mimeType.toLowerCase() === "application/pdf" || mimeType.toLowerCase() === "text/html";
// Only hardened HtmlRender artifacts are stored with the reserved "-html.html" attachment suffix.
const isHardenedHtmlRenderAttachmentPath = (lowerPath: string): boolean =>
  /-html\.html$/.test(lowerPath);

export function downloadContentDisposition(fileName?: string): string {
  if (fileName === undefined) {
    return "attachment";
  }
  // toWellFormed: encodeURIComponent throws URIError on unpaired surrogates.
  const sanitized = fileName.toWellFormed().replace(/[\p{Cc}\p{Cf}"/\\]/gu, "_");
  const asciiFallback = sanitized.replace(/[^\u0020-\u007e]/g, "_");
  const needsExtended = asciiFallback !== sanitized;
  const extendedName = encodeURIComponent(sanitized).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"${
    needsExtended ? `; filename*=UTF-8''${extendedName}` : ""
  }`;
}

export function assetResponseHeaders(
  filePath: string,
  options?: {
    readonly download?: boolean;
    readonly fileName?: string;
    readonly mimeType?: string;
    readonly protected?: boolean;
    readonly attachment?: boolean;
    readonly renderIntent?: "file-preview";
  },
): Record<string, string> {
  const lowerPath = filePath.toLowerCase();
  const inlineMimeType = options?.mimeType?.split(";", 1)[0]?.trim();
  const htmlPolicy =
    options?.renderIntent === "file-preview"
      ? WORKSPACE_PREVIEW_CSP
      : options?.attachment && !isHardenedHtmlRenderAttachmentPath(lowerPath)
        ? RESTRICTED_ASSET_CSP
        : HTML_RENDER_RESPONSE_CSP;
  return {
    "Cache-Control":
      options?.protected || options?.attachment ? "private, no-store" : "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    ...(options?.attachment
      ? {
          "Content-Disposition": "inline",
          "Content-Security-Policy":
            inlineMimeType?.toLowerCase() === "application/pdf"
              ? "default-src 'none'; base-uri 'none'; form-action 'none'"
              : RESTRICTED_ASSET_CSP,
          "Referrer-Policy": "no-referrer",
          "X-DNS-Prefetch-Control": "off",
        }
      : {}),
    ...(options?.download
      ? {
          "Content-Disposition": downloadContentDisposition(options.fileName),
          "Content-Security-Policy": RESTRICTED_ASSET_CSP,
          "Content-Type":
            options.mimeType !== undefined && isSafeDownloadMimeType(options.mimeType)
              ? options.mimeType
              : "application/octet-stream",
        }
      : inlineMimeType !== undefined && isSafeInlineMediaMimeType(inlineMimeType)
        ? { "Content-Type": inlineMimeType }
        : inlineMimeType !== undefined && isSafeInlineDocumentMimeType(inlineMimeType)
          ? {
              "Content-Type":
                inlineMimeType.toLowerCase() === "text/html"
                  ? "text/html; charset=utf-8"
                  : "application/pdf",
              ...(inlineMimeType.toLowerCase() === "text/html"
                ? { "Content-Security-Policy": htmlPolicy }
                : {}),
            }
          : lowerPath.endsWith(".html") || lowerPath.endsWith(".htm")
            ? {
                "Content-Type": "text/html; charset=utf-8",
                "Content-Security-Policy": htmlPolicy,
              }
            : {}),
    ...(!options?.download && lowerPath.endsWith(".svg")
      ? { "Content-Security-Policy": SVG_CONTENT_SECURITY_POLICY }
      : {}),
  };
}
