import { useLayoutEffect, useRef, useState } from "react";

import { animatePanelSpring } from "~/ui/motion/panelSpring";

/** The library owns committed sizes. This clip changes the *actual flex boundary*
 * between them without changing its layout/drag state or scaling the editor. */
export function useDesktopDockEdge(
  desktop: boolean,
  open: boolean,
  width: number,
  instant: boolean,
) {
  const panelRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const last = useRef({ desktop, open });
  const running = useRef<ReturnType<typeof animatePanelSpring> | null>(null);
  const [held, setHeld] = useState(open);
  const [moving, setMoving] = useState(false);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- sync transient DOM presence to an interruptible desktop geometry transition before paint
  useLayoutEffect(() => {
    const previous = last.current;
    last.current = { desktop, open };
    const panel = panelRef.current;
    const column = columnRef.current;
    const interrupted = running.current;
    // Sample before cancelling: the underlying library layout already holds its final size.
    const paintedWidth = panel?.getBoundingClientRect().width ?? 0;
    const velocity = interrupted?.interrupt().velocity ?? 0;
    running.current = null;
    if (panel?.style.maxWidth === "0px") panel.style.removeProperty("max-width");

    const settle = () => {
      if (column) column.style.removeProperty("width");
      setMoving(false);
      setHeld(open);
    };
    if (
      !desktop ||
      !previous.desktop ||
      previous.open === open ||
      instant ||
      !panel ||
      !column ||
      !panel.animate
    ) {
      settle();
      return;
    }

    const from = open && !interrupted ? 0 : paintedWidth;
    const to = open ? width : 0;
    if (Math.abs(to - from) < 1 && !velocity) {
      settle();
      return;
    }
    setHeld(true);
    setMoving(true);
    column.style.width = `${open || interrupted ? width : paintedWidth}px`;
    running.current = animatePanelSpring(panel, from, to, velocity, (size) => ({
      maxWidth: `${size}px`,
    }));
    const { animation } = running.current;
    animation.onfinish = () => {
      if (running.current?.animation !== animation) return;
      // Keep the zero-width cap until React unmounts the closed track.
      if (!open) panel.style.maxWidth = "0px";
      animation.cancel();
      running.current = null;
      settle();
    };
  }, [desktop, open, width, instant]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- discard a compositor effect belonging to an unmounted workspace
  useLayoutEffect(
    () => () => {
      running.current?.animation.cancel();
      running.current = null;
    },
    [],
  );
  return { panelRef, columnRef, mounted: desktop && (open || held), moving };
}
