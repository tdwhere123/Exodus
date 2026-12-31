export interface ImageDecodeRequest {
  readonly image: HTMLImageElement;
  readonly identity: string;
}

/** Resolve the actually decoded, still-mounted pixels once for a source.
 * Browser-native images and fallback object URLs use the same readiness fence.
 */
export function decodeVisibleImage(
  pending: { current: ImageDecodeRequest | null },
  image: HTMLImageElement,
  identity: string,
  onReady: () => void,
) {
  if (pending.current?.image === image && pending.current.identity === identity) return;
  const request = { image, identity };
  pending.current = request;
  const actual = image.getAttribute("src");
  const settle = () => {
    if (pending.current !== request) return;
    pending.current = null;
    if (
      image.isConnected &&
      image.getAttribute("src") === actual &&
      image.complete &&
      image.naturalWidth > 0
    )
      onReady();
  };
  // Some complete SVGs reject decode; a still-valid complete image is usable.
  // Source replacements and errors never settle the prior request.
  if (typeof image.decode === "function") void image.decode().then(settle, settle);
  else settle();
}
