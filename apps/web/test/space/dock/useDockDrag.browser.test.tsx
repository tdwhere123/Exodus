import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { useRef } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../render";
import { applyDockCommandToLayout, type DockDragSource } from "~/space/dock/dockCommands";
import { useDockDrag, type DockDragController } from "~/space/dock/useDockDrag";
import { createDefaultSpaceLayout, createViewRef, type SpaceLayout } from "~/space/spaceLayout";
import { createViewRegistry, defineViewManifest } from "~/space/viewRegistry";
import { ChatCircle } from "~/ui/icons";

const VIEW = createViewRef({
  kind: "conversation",
  conversationId: "dragged-companion" as ConversationId,
  presentation: "timeline",
});
const REGISTRY = createViewRegistry([
  defineViewManifest({
    kind: "conversation",
    domain: "conversation",
    title: () => "Companion",
    icon: ChatCircle,
    containers: ["activity", "resources", "sheet"],
    identityKey: resourceRefIdentityKey,
    persistenceKey: resourceRefIdentityKey,
    load: async () => ({ default: () => null }),
    defaultEnabled: true,
    disableable: false,
  }),
]);

function DragHarness({
  layout = createDefaultSpaceLayout(),
  source = { container: "new" },
  revision = 0,
  reducedMotion = false,
  onCommit = () => true,
  onClick = () => {},
}: {
  layout?: SpaceLayout;
  source?: DockDragSource;
  revision?: number;
  reducedMotion?: boolean;
  onCommit?: (command: Parameters<typeof applyDockCommandToLayout>[1], revision: number) => boolean;
  onClick?: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const dock = useDockDrag({
    layout,
    revision,
    registry: REGISTRY,
    freeformStage: stage,
    reducedMotion,
    onCommit,
  });
  return (
    <>
      <div
        data-testid="stage"
        ref={stage}
        style={{ position: "fixed", inset: "0 auto auto 0", width: 1000, height: 700 }}
      />
      <button
        type="button"
        style={{ position: "fixed", left: 100, top: 100, width: 120, height: 30 }}
        onClick={onClick}
        onPointerDown={(event) =>
          dock.startTabDrag(
            {
              viewRef: VIEW,
              source,
              title: "Companion",
              icon: ChatCircle,
              ...(source.container === "floating"
                ? { floatingBounds: layout.floating[0]!.bounds }
                : {}),
            },
            event,
          )
        }
      >
        Drag
      </button>
      <div
        ref={(node) => dock.registerZone("activity-tabs", node)}
        style={{ position: "fixed", left: 400, top: 400, width: 300, height: 32 }}
      />
      <output>
        {JSON.stringify({ dragState: dock.dragState, settlingGhost: dock.settlingGhost })}
      </output>
    </>
  );
}

function pointer(target: EventTarget, type: string, x: number, y: number, pointerId = 1) {
  flushSync(() =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId,
        button: 0,
        clientX: x,
        clientY: y,
      }),
    ),
  );
}

function snapshot(container: HTMLElement) {
  return JSON.parse(container.querySelector("output")!.textContent!) as Pick<
    DockDragController,
    "dragState" | "settlingGhost"
  >;
}

describe("dock gesture lifecycle", () => {
  it("refreshes floating geometry with a stationary pointer and keeps reduced-motion fusion disabled", async () => {
    const bounds = { x: 100, y: 100, width: 340, height: 320 };
    const layout = applyDockCommandToLayout(
      createDefaultSpaceLayout(),
      {
        kind: "float-view",
        identityKey: VIEW.identityKey,
        openResource: VIEW.resource,
        bounds,
      },
      REGISTRY,
    )!;
    const source = { container: "floating", paneId: layout.floating[0]!.paneId } as const;
    await using screen = await render(<DragHarness layout={layout} source={source} />, {
      router: false,
    });
    pointer(screen.container.querySelector("button")!, "pointerdown", 120, 110);
    pointer(window, "pointermove", 450, 410);
    const before = snapshot(screen.container).dragState!;
    expect(before.fusionSource).toBeDefined();
    expect(before.moving?.bounds.x).toBe(430);

    screen.container.querySelector<HTMLElement>('[data-testid="stage"]')!.style.left = "40px";
    flushSync(() => window.dispatchEvent(new Event("resize")));
    const after = snapshot(screen.container).dragState!;
    expect(after.target).toEqual(before.target);
    expect(after.moving?.bounds.x).toBe(390);

    await screen.rerender(<DragHarness layout={layout} source={source} reducedMotion />);
    flushSync(() => window.dispatchEvent(new Event("scroll")));
    expect(snapshot(screen.container).dragState?.fusionSource).toBeUndefined();
    expect(snapshot(screen.container).dragState?.moving).toBeDefined();
  });

  it("remeasures a new companion at release, commits once and expires visual feedback independently", async () => {
    using _timers = fakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const onCommit = vi.fn(() => true);
    await using screen = await render(<DragHarness onCommit={onCommit} />, { router: false });
    const button = screen.container.querySelector("button")!;
    pointer(button, "pointerdown", 120, 110);
    pointer(window, "pointermove", 450, 410);
    expect(snapshot(screen.container).dragState?.command?.kind).toBe("move-to-activity");
    pointer(window, "pointerup", 800, 600);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: "float-view",
        identityKey: VIEW.identityKey,
        openResource: VIEW.resource,
      }),
      0,
    );
    const firstId = snapshot(screen.container).settlingGhost!.id;
    pointer(window, "pointerup", 800, 600);
    expect(onCommit).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTime(220));
    expect(snapshot(screen.container).settlingGhost).toBeNull();

    pointer(button, "pointerdown", 120, 110);
    pointer(window, "pointermove", 450, 410);
    pointer(window, "pointerup", 450, 410);
    expect(snapshot(screen.container).settlingGhost!.id).toBeGreaterThan(firstId);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it.each(["Escape", "pointercancel", "blur", "revision"] as const)(
    "cancels on %s without committing and preserves keyboard clicks",
    async (cancel) => {
      const onCommit = vi.fn(() => true);
      const onClick = vi.fn();
      await using screen = await render(<DragHarness onCommit={onCommit} onClick={onClick} />, {
        router: false,
      });
      const button = screen.container.querySelector("button")!;
      pointer(button, "pointerdown", 120, 110);
      pointer(window, "pointermove", 450, 410, 2);
      expect(snapshot(screen.container).dragState).toBeNull();
      pointer(window, "pointermove", 450, 410);
      expect(snapshot(screen.container).dragState).not.toBeNull();
      if (cancel === "revision") {
        await screen.rerender(<DragHarness onCommit={onCommit} onClick={onClick} revision={1} />);
      } else if (cancel === "pointercancel") {
        pointer(window, cancel, 450, 410);
      } else {
        flushSync(() =>
          window.dispatchEvent(
            cancel === "Escape"
              ? new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
              : new Event("blur"),
          ),
        );
      }
      pointer(window, "pointerup", 450, 410);
      expect(snapshot(screen.container).dragState).toBeNull();
      expect(snapshot(screen.container).settlingGhost).toBeNull();
      expect(onCommit).not.toHaveBeenCalled();
      flushSync(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
      expect(onClick).toHaveBeenCalledTimes(1);
    },
  );

  it("does not show settlement for a rejected command or an ordinary click", async () => {
    const onCommit = vi.fn(() => false);
    await using screen = await render(<DragHarness onCommit={onCommit} />, { router: false });
    const button = screen.container.querySelector("button")!;
    pointer(button, "pointerdown", 120, 110);
    pointer(window, "pointermove", 122, 111);
    pointer(window, "pointerup", 122, 111);
    expect(onCommit).not.toHaveBeenCalled();
    pointer(button, "pointerdown", 120, 110);
    pointer(window, "pointermove", 450, 410);
    pointer(window, "pointerup", 450, 410);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(snapshot(screen.container).settlingGhost).toBeNull();
  });
});
