import { msg } from "gt-react";
import { PreviewError } from "~/domains/files/preview-core/state/previewFailure";
import { m } from "~/i18n/messages";

export async function readBoundedDocument(
  src: string,
  signal: AbortSignal,
  limit: number,
  cache: RequestCache = "default",
) {
  const response = await fetch(src, { signal, cache });
  if (!response.ok || Number(response.headers.get("content-length")) > limit)
    throw new PreviewError({ code: "document-unavailable-or-too-large" });
  const reader = response.body?.getReader();
  if (!reader) throw new PreviewError({ code: "document-unavailable" });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new PreviewError({ code: "document-too-large" });
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return new Blob(chunks).arrayBuffer();
}

export async function readOfficeFile(src: string, signal: AbortSignal, maxBytes: number) {
  const response = await fetch(src, { signal });
  if (!response.ok) {
    throw new Error(m(msg("The file could not be loaded. Close it and try again.")));
  }
  if (Number(response.headers.get("content-length")) > maxBytes) {
    throw new Error(m(msg("Preview limited to files under 50 MB.")));
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error(m(msg("The file is unavailable.")));
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        throw new Error(m(msg("Preview limited to files under 50 MB.")));
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return new Blob(chunks).arrayBuffer();
}
