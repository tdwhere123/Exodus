import { injectHtmlRenderBootstrap } from "@exodus/shared/htmlRender";

export const MAX_HTML_RENDER_BYTES = 25 * 1024 * 1024;

const DOCUMENT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

export const HTML_RENDER_RESPONSE_CSP = `${DOCUMENT_CSP}; sandbox allow-scripts`;

const DOCUMENT_START =
  /^(\s*<!doctype html>)(?:\s*<html(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>)?(?:\s*<head(?=[\s>])(?:[^"'<>]|"[^"]*"|'[^']*')*>)?/i;

export function prepareRenderDocument(html: string): string {
  const document = injectHtmlRenderBootstrap(html);
  // Only positioning after known opening tags keeps the CSP in the parser's head,
  // before any caller markup can start loading resources.
  const start = DOCUMENT_START.exec(document)?.[0];
  const at = start?.length ?? 0;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${DOCUMENT_CSP}">`;
  return `${start ?? "<!doctype html>"}${meta}${document.slice(at)}`;
}
