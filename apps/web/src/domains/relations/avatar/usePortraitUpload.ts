import { useEffect, useRef, type RefObject } from "react";

function cancelRead(pending: RefObject<FileReader | null>) {
  pending.current?.abort();
  pending.current = null;
}

/** A later choice or closing the editor invalidates both file reading and image decoding. */
export function usePortraitUpload(open: boolean) {
  const pending = useRef<FileReader | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel the pending FileReader when the retained dialog closes or switches Bot
  useEffect(() => {
    if (open) return () => cancelRead(pending);
  }, [open]);

  function read(file: File, finish: (avatar: string | null) => void) {
    cancelRead(pending);
    const reader = new FileReader();
    pending.current = reader;
    const settle = (result: string | null) => {
      if (pending.current !== reader) return;
      pending.current = null;
      finish(result);
    };
    reader.onerror = () => settle(null);
    reader.onload = () => {
      const avatar = reader.result;
      if (typeof avatar !== "string" || !avatar.startsWith("data:image/")) return settle(null);
      const image = new Image();
      image.src = avatar;
      void image.decode().then(
        () => settle(avatar),
        () => settle(null),
      );
    };
    reader.readAsDataURL(file);
  }
  return { read, cancel: () => cancelRead(pending) };
}
