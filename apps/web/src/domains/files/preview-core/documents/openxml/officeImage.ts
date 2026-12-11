import { IMAGE_DIMENSIONS_HEADER_BYTES, readImageDimensions } from "@exodus/shared/imageDimensions";
import { decodeHTMLAttribute } from "entities";

const MAX_OFFICE_IMAGE_PIXELS = 16_777_216;
const SAFE_IMAGE_DATA_URL = /^data:image\/(png|jpeg|gif|webp);base64,([a-z\d+/]*={0,2})$/i;

export function isSafeBitmapImageBytes(bytes: Uint8Array): boolean {
  const size = readImageDimensions(bytes.subarray(0, IMAGE_DIMENSIONS_HEADER_BYTES));
  return (
    size !== null &&
    size.width > 0 &&
    size.height > 0 &&
    size.width <= MAX_OFFICE_IMAGE_PIXELS / size.height
  );
}

export function isSafeBase64ImageDataUrl(src: string): boolean {
  const trimmed = decodeHTMLAttribute(src).trim();
  const match = SAFE_IMAGE_DATA_URL.exec(trimmed);
  if (!match) return false;
  const base64 = match[2] ?? "";
  if (base64.length === 0 || base64.length % 4 === 1) return false;
  if (base64.endsWith("=") && base64.length % 4 !== 0) return false;
  const prefix = base64.slice(0, 4 * Math.ceil(IMAGE_DIMENSIONS_HEADER_BYTES / 3));
  try {
    const header = Uint8Array.from(atob(prefix), (char) => char.charCodeAt(0));
    return isSafeBitmapImageBytes(header);
  } catch {
    return false;
  }
}

export function encodeBytesBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}
