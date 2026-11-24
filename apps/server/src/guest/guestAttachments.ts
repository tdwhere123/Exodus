import { markdownDestinationHostPath } from "@t3tools/shared/markdownLinks";
import { chatMarkdownImageSources } from "@t3tools/shared/markdownPipeline";
import { isAbsolutePath, isNetworkPath } from "@t3tools/shared/path";

/** Bytes needed to check the supported image signatures. */
export const GUEST_IMAGE_HEADER_BYTES = 12;

const startsWith = (header: Uint8Array, bytes: ReadonlyArray<number>, offset = 0) =>
  bytes.every((byte, index) => header[offset + index] === byte);
const ascii = (text: string) => Array.from(text, (character) => character.charCodeAt(0));

/** An image must be what its type says, so a renamed HTML page never travels as one. */
const IMAGE_SIGNATURES: Readonly<Record<string, (header: Uint8Array) => boolean>> = {
  "image/png": (header) => startsWith(header, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (header) => startsWith(header, [0xff, 0xd8, 0xff]),
  "image/gif": (header) => startsWith(header, ascii("GIF8")),
  "image/webp": (header) =>
    startsWith(header, ascii("RIFF")) && startsWith(header, ascii("WEBP"), 8),
};

export const matchesImageSignature = (mimeType: string, header: Uint8Array) =>
  IMAGE_SIGNATURES[mimeType]?.(header) === true;

const IMAGE_TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);

/**
 * The type of a host image a guest may ask for by path, or null. A network path never qualifies:
 * it would make the host reach out to another machine.
 */
export function guestHostImageType(path: string): string | null {
  if (!isAbsolutePath(path) || isNetworkPath(path)) return null;
  return IMAGE_TYPE_BY_EXTENSION.get(path.split(".").at(-1)!.toLowerCase()) ?? null;
}

/**
 * Whether an agent reply shows the image at `path`, so the guest already sees it. `imageSources`
 * lets the caller reuse a reply's parse across requests.
 */
export function repliesShowImage<Reply extends { readonly text: string }>(
  path: string,
  replies: ReadonlyArray<Reply>,
  imageSources: (reply: Reply) => ReadonlyArray<string> = (reply) =>
    chatMarkdownImageSources(reply.text),
) {
  // Parsing is the slow part; a reply with no image syntax shows no image.
  return replies.some(
    (reply) =>
      (reply.text.includes("![") || /<img/i.test(reply.text)) &&
      imageSources(reply).some((source) => markdownDestinationHostPath(source) === path),
  );
}
