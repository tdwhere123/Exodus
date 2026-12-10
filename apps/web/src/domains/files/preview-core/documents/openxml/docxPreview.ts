import type JSZip from "jszip";
import mammoth from "mammoth";
import { PreviewError } from "~/domains/files/preview-core/state/previewFailure";
import { sanitizeDocxHtmlText } from "./docxSanitizer";
import { encodeBytesBase64, isSafeBitmapImageBytes } from "./officeImage";

const MAX_DOCX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_DOCX_MARKUP_BYTES = 16 * 1024 * 1024;

const ALLOWED_IMAGE_MIMES = new Map<string, string>([
  ["image/png", "png"],
  ["image/jpeg", "jpeg"],
  ["image/jpg", "jpeg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
]);

/**
 * Converts a pre-validated DOCX archive to bounded, sanitized HTML using mammoth.
 * Relies on `officeArchive.ts` having already enforced zip-bomb, XXE, and XML depth guards.
 */
export async function openDocxPreview(
  archive: JSZip,
  initialTruncated = false,
): Promise<{ readonly type: "docx"; readonly html: string; readonly truncated: boolean }> {
  let truncated = initialTruncated;
  let mediaBytes = 0;

  // Repack the already-validated archive without recompression before passing to mammoth.
  const arrayBuffer = await archive.generateAsync({ type: "arraybuffer", compression: "STORE" });
  // Browser builds read `arrayBuffer` while Node test runs read `buffer`.
  const nodeBuffer = (globalThis as { Buffer?: { from(input: ArrayBuffer): unknown } }).Buffer;
  const input = (
    typeof nodeBuffer?.from === "function"
      ? { arrayBuffer, buffer: nodeBuffer.from(arrayBuffer) }
      : { arrayBuffer }
  ) as { arrayBuffer: ArrayBuffer };

  const result = await mammoth.convertToHtml(input, {
    externalFileAccess: false,
    includeEmbeddedStyleMap: false,
    convertImage: mammoth.images.imgElement(async (image) => {
      const subType = ALLOWED_IMAGE_MIMES.get(image.contentType.toLowerCase());
      if (!subType) {
        truncated = true;
        return { src: "" };
      }
      const rawBuffer = await image.readAsArrayBuffer();
      const bytes = new Uint8Array(rawBuffer);
      if (
        bytes.byteLength === 0 ||
        bytes.byteLength > MAX_DOCX_IMAGE_BYTES ||
        !isSafeBitmapImageBytes(bytes)
      ) {
        truncated = true;
        return { src: "" };
      }
      const estimatedDataChars = Math.ceil((bytes.byteLength * 4) / 3) + 100;
      if (mediaBytes + estimatedDataChars > MAX_DOCX_MARKUP_BYTES) {
        truncated = true;
        return { src: "" };
      }
      mediaBytes += estimatedDataChars;
      return { src: `data:image/${subType};base64,${encodeBytesBase64(bytes)}` };
    }),
  });

  const html = sanitizeDocxHtmlText(result.value);
  if (html.length > MAX_DOCX_MARKUP_BYTES) {
    throw new PreviewError({ code: "rendered-too-large" });
  }
  return { type: "docx", html, truncated };
}
