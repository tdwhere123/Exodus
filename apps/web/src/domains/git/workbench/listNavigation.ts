import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

/** Navigate visible list entries without activating a file or a repository action. */
export function navigateListRows(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return;
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-list-row]"),
  );
  const index = rows.findIndex((row) => row === event.target);
  if (index < 0) return;

  event.preventDefault();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? rows.length - 1
        : index + (event.key === "ArrowDown" ? 1 : -1);
  rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
}

export function useDrilldownFocus(detailKey: string | null, closeButtonSlot: string) {
  const viewRef = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Focus follows the visible pane after CSS hides or reveals the selected row.
  useLayoutEffect(() => {
    if (!origin.current) return;
    if (detailKey === null) {
      origin.current.focus();
      origin.current = null;
    } else if (!origin.current.getClientRects().length) {
      viewRef.current
        ?.querySelector<HTMLButtonElement>(`[data-slot="${closeButtonSlot}"]`)
        ?.focus();
    }
  }, [detailKey, closeButtonSlot]);
  function rememberRow(id: string) {
    origin.current =
      viewRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`) ?? null;
  }
  return { viewRef, rememberRow };
}
