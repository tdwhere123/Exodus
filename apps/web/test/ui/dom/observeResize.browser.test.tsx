import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";

import { observeResize } from "~/ui/dom/observeResize";
import { render } from "../../render";

describe("observeResize (LD-09 / E13 flushSync)", () => {
  it("never triggers React flushSync-inside-lifecycle errors when ResizeObserver fires during commit", async () => {
    using _cleanup = { [Symbol.dispose]: () => vi.restoreAllMocks() };
    const originalResizeObserver = globalThis.ResizeObserver;
    const errorSpy = vi.spyOn(console, "error");
    let triggerSyncDelivery: (() => void) | null = null;

    class SynchronousLifecycleResizeObserver {
      private readonly cb: ResizeObserverCallback;
      private readonly observed = new Set<Element>();
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element) {
        this.observed.add(target);
        const entry = {
          target,
          contentRect: { width: 320, height: 180 } as DOMRectReadOnly,
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        } as ResizeObserverEntry;
        // Fire synchronously inside React's commit/useLayoutEffect lifecycle to reproduce E13
        this.cb([entry], this as unknown as ResizeObserver);
        triggerSyncDelivery = () => {
          this.cb(
            [
              {
                ...entry,
                contentRect: { width: 640, height: 240 } as DOMRectReadOnly,
              } as ResizeObserverEntry,
            ],
            this as unknown as ResizeObserver,
          );
        };
      }
      unobserve(target: Element) {
        this.observed.delete(target);
      }
      disconnect() {
        this.observed.clear();
      }
    }

    globalThis.ResizeObserver =
      SynchronousLifecycleResizeObserver as unknown as typeof ResizeObserver;

    try {
      function ResizedWidget() {
        const ref = useRef<HTMLDivElement>(null);
        const [width, setWidth] = useState(0);
        useLayoutEffect(() => {
          const el = ref.current;
          if (!el) return;
          return observeResize(el, ([entry]) => {
            setWidth(entry?.contentRect.width ?? 0);
          });
        }, []);
        return (
          <div ref={ref} data-testid="width">
            {width}
          </div>
        );
      }

      await using screen = await render(<ResizedWidget />);

      await vi.waitFor(() => {
        expect(screen.container.textContent).toBe("320");
      });

      // Also verify re-entrancy inside an explicit flushSync produces zero lifecycle errors
      flushSync(() => {
        triggerSyncDelivery?.();
      });

      await vi.waitFor(() => {
        expect(screen.container.textContent).toBe("640");
      });

      const flushSyncErrors = errorSpy.mock.calls.filter((args) =>
        args.some((arg) => String(arg).includes("flushSync")),
      );
      expect(flushSyncErrors).toEqual([]);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });

  it("delivers resize-driven layout changes without entering the native observer loop", async () => {
    const errors: string[] = [];
    const onError = (event: ErrorEvent) => {
      if (event.message.includes("ResizeObserver")) errors.push(event.message);
    };
    const target = document.createElement("div");
    target.style.width = "100px";
    target.style.height = "10px";
    document.body.append(target);
    window.addEventListener("error", onError);
    const widths: number[] = [];
    const stop = observeResize(target, ([entry]) => {
      if (!entry) return;
      const width = entry.contentRect.width;
      widths.push(width);
      if (width === 100) target.style.width = "200px";
    });
    try {
      await expect.poll(() => widths).toEqual([100, 200]);
      expect(errors).toEqual([]);
    } finally {
      stop();
      window.removeEventListener("error", onError);
      target.remove();
    }
  });
});
