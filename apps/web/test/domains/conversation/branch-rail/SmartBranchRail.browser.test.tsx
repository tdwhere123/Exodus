import "~/gallery/gallery.css";

import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../render";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import {
  type BranchRailSourceItem,
  SmartBranchRail,
} from "~/domains/conversation/branch-rail/SmartBranchRail";

const turn = (
  id: string,
  role: "user" | "assistant",
  parentId: string | null,
  branchId = "main",
  markdown = `Message **${id}** about offline sync`,
): BranchRailSourceItem => ({
  kind: "turn",
  id,
  role,
  parentId,
  branchId,
  markdown,
  authorLabel: role === "user" ? "You" : "Mira",
  timestamp: "09:12",
  branchLabel: branchId === "main" ? undefined : "CRDT branch",
});

const ITEMS: readonly BranchRailSourceItem[] = [
  turn("u1", "user", null),
  turn("a1", "assistant", "u1"),
  { kind: "worker", id: "worker-1" },
  turn("u2", "user", "a1"),
  turn("a2", "assistant", "u2"),
  turn("f1", "user", "a1", "fork", "Would a **CRDT** be simpler?"),
  turn("f2", "assistant", "f1", "fork"),
  { kind: "tool", id: "tool-1" },
];

function Host({
  width,
  onSelectTurn = () => {},
}: {
  readonly width: number;
  readonly onSelectTurn?: (id: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={hostRef}
      {...resolveExodusThemeAttributes()}
      style={{ width, height: 420, position: "relative" }}
    >
      <div style={{ position: "absolute", top: 0, right: 16, bottom: 0 }}>
        <SmartBranchRail
          items={ITEMS}
          activeBranchId="main"
          visibleRange={{ start: 2, end: 3 }}
          onSelectTurn={(selected) => onSelectTurn(selected.id)}
          hostRef={hostRef}
        />
      </div>
    </div>
  );
}

describe("SmartBranchRail", () => {
  it("keeps the resting and expanded curve on its real buttons when the window is translated", async () => {
    await page.viewport(1200, 800);
    const items = Array.from({ length: 40 }, (_, i) =>
      turn(String(i), "user", i ? String(i - 1) : null),
    );
    const branch = turn("child", "assistant", "37", "fork");
    const select = vi.fn();
    await using screen = await render(
      <div {...resolveExodusThemeAttributes()} style={{ width: 900, height: 520 }}>
        <SmartBranchRail
          items={[...items, branch]}
          activeBranchId="main"
          visibleRange={{ start: 39, end: 39 }}
          onSelectTurn={select}
        />
      </div>,
      { router: false },
    );
    const edge = screen.container.querySelector<SVGPathElement>("path[data-fork]")!;
    const parent = screen.container.querySelector<HTMLElement>('[data-turn-id="37"]')!;
    const child = screen.container.querySelector<HTMLElement>('[data-turn-id="child"]')!;
    const checkAlignment = () => {
      const matrix = edge.getScreenCTM()!;
      for (const [distance, button] of [
        [0, parent],
        [edge.getTotalLength(), child],
      ] as const) {
        const point = edge.getPointAtLength(distance).matrixTransform(matrix);
        const rect = button.getBoundingClientRect();
        expect(point.x).toBeCloseTo(rect.left + rect.width / 2, 0);
        expect(point.y).toBeCloseTo(rect.top + rect.height / 2, 0);
        expect(button.contains(document.elementFromPoint(point.x, point.y))).toBe(true);
      }
    };
    expect(child.getBoundingClientRect().top - parent.getBoundingClientRect().top).toBeGreaterThan(
      30,
    );
    checkAlignment();
    await userEvent.hover(child);
    checkAlignment();
    await userEvent.click(child);
    await expect
      .poll(() => screen.container.querySelector('[data-branch-part="preview"]'))
      .toBeNull();
    expect(select).toHaveBeenCalledExactlyOnceWith(branch);
  });

  it("keeps sibling fork shortcuts bounded and opens each real branch by keyboard", async () => {
    await page.viewport(1200, 800);
    const branches = Array.from({ length: 20 }, (_, i) =>
      turn("f" + i, "assistant", "29", "fork" + i),
    );
    const onSelectTurn = vi.fn();
    await using screen = await render(
      <div {...resolveExodusThemeAttributes()} style={{ width: 900, height: 520 }}>
        <SmartBranchRail
          items={[
            ...Array.from({ length: 30 }, (_, i) =>
              turn(String(i), "user", i ? String(i - 1) : null),
            ),
            ...branches,
          ]}
          activeBranchId="main"
          visibleRange={{ start: 0, end: 0 }}
          onSelectTurn={onSelectTurn}
        />
      </div>,
      { router: false },
    );
    const rail = screen.container.querySelector<HTMLElement>("[data-branch-rail]")!;
    expect(rail.offsetWidth).toBeLessThan(60);
    expect(rail.querySelectorAll("[data-branch-node]")).toHaveLength(11);
    rail.querySelector<HTMLElement>("[tabindex='0']")!.focus();
    await userEvent.keyboard("{End}{Enter}");
    const choices = () =>
      document.querySelectorAll<HTMLElement>('[data-branch-part="fork-choices"] button');
    await vi.waitFor(() => expect(choices()).toHaveLength(20));
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("data-turn-id")).toBe("f0"));
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(choices()).toHaveLength(20));
    expect(onSelectTurn).not.toHaveBeenCalled();
    choices()[19]!.focus();
    await userEvent.keyboard("{Enter}");
    expect(onSelectTurn).toHaveBeenCalledExactlyOnceWith(branches[19]);
  });
  it("keeps a bounded, hittable slice and mounts distant keyboard destinations before focus", async () => {
    await page.viewport(1200, 800);
    const items = Array.from({ length: 1000 }, (_, i) =>
      turn(String(i), "user", i ? String(i - 1) : null),
    );
    const select = vi.fn();
    const timelineRef = { current: document.createElement("div") };
    const host = (start: number, rows = items) => (
      <div {...resolveExodusThemeAttributes()} style={{ width: 900, height: 520 }}>
        <SmartBranchRail
          timelineRef={timelineRef}
          items={rows}
          activeBranchId="main"
          visibleRange={{ start, end: start }}
          onSelectTurn={select}
        />
      </div>
    );
    await using screen = await render(host(480), { router: false });
    const viewport = screen.container.querySelector<HTMLElement>(
      '[data-branch-part="rail-viewport"]',
    )!;
    const buttons = () => viewport.querySelectorAll<HTMLElement>("[data-branch-node]");
    const visible = () =>
      [...buttons()].filter((button) => Number(getComputedStyle(button).opacity) > 0);
    await vi.waitFor(() =>
      expect(visible().map((button) => button.dataset.turnId)).toEqual(["479", "480", "481"]),
    );
    expect(getComputedStyle(buttons()[0]!).pointerEvents).toBe("none");
    await userEvent.hover(viewport);
    await vi.waitFor(() => expect(visible()).toHaveLength(11));
    await userEvent.unhover(viewport);
    await vi.waitFor(() => expect(visible()).toHaveLength(3));
    expect(buttons()).toHaveLength(11);
    expect(viewport.querySelectorAll("path")).toHaveLength(12);
    expect(viewport.dataset.fadeStart).toBe("true");
    expect(viewport.dataset.fadeEnd).toBe("true");
    const rect = viewport.getBoundingClientRect();
    expect(rect.height).toBe(224);
    expect(
      document.elementFromPoint(rect.left + 12, rect.top - 10)?.closest("[data-branch-rail]"),
    ).toBeNull();
    viewport.querySelector<HTMLElement>('[tabindex="0"]')!.focus();
    for (const [key, id] of [
      ["Home", "0"],
      ["End", "999"],
      ["ArrowUp", "998"],
    ] as const) {
      await userEvent.keyboard("{" + key + "}");
      const active = document.activeElement!;
      expect(active.getAttribute("data-turn-id")).toBe(id);
      await vi.waitFor(() => {
        const activeBox = active.getBoundingClientRect();
        expect(activeBox.top).toBeGreaterThanOrEqual(rect.top);
        expect(activeBox.bottom).toBeLessThanOrEqual(rect.bottom);
      });
      expect(getComputedStyle(active).outlineStyle).not.toBe("none");
    }
    await userEvent.keyboard("{Enter}");
    expect(select).toHaveBeenCalledWith(items[998]);
    await screen.rerender(host(0, items.slice(0, 30)));
    await screen.rerender(host(0));
    expect(viewport.dataset.fadeStart).toBeUndefined();
    viewport.querySelector<HTMLElement>('[tabindex="0"]')!.focus();
    await userEvent.keyboard("{End}");
    viewport.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 16 }),
    );
    await vi.waitFor(() => expect(viewport.dataset.fadeStart).toBeUndefined());
    await screen.rerender(host(999));
    expect(viewport.dataset.fadeEnd).toBeUndefined();
    expect(buttons()).toHaveLength(11);
  });

  it("draws only conversation turns, with hollow user and filled assistant nodes", async () => {
    await page.viewport(1200, 800);
    await using screen = await render(<Host width={900} />, { router: false });
    const rail = screen.getByRole("navigation", { name: "Conversation branches" });
    await expect.element(rail).toBeVisible();
    const nodes = screen.container.querySelectorAll<HTMLElement>("[data-branch-node]");
    expect([...nodes].map((node) => node.dataset.turnId)).toEqual([
      "u1",
      "a1",
      "u2",
      "a2",
      "f1",
      "f2",
    ]);
    expect(screen.container.querySelector('[data-turn-id="worker-1"]')).toBeNull();
    const userDot = screen.container.querySelector('[data-turn-id="u1"] [data-branch-dot]')!;
    const assistantDot = screen.container.querySelector('[data-turn-id="a1"] [data-branch-dot]')!;
    expect(getComputedStyle(userDot).boxShadow).toContain("inset");
    expect(getComputedStyle(assistantDot).boxShadow).toBe("none");
    expect(screen.container.querySelectorAll("path[data-fork]")).toHaveLength(1);
    expect(
      [...nodes]
        .filter((node) => !node.hasAttribute("data-reveal"))
        .map((node) => node.dataset.turnId),
    ).toEqual(["a1", "u2", "a2", "f1", "f2"]);
    expect(screen.container.querySelector('[data-turn-id="f1"]')?.hasAttribute("data-lit")).toBe(
      false,
    );
    const current = screen.container.querySelectorAll('[aria-current="location"]');
    expect([...current].map((node) => node.getAttribute("data-turn-id"))).toEqual(["u2"]);
  });

  it("magnifies nodes near the pointer and previews the hovered turn in glass", async () => {
    await page.viewport(1200, 800);
    await using screen = await render(<Host width={900} />, { router: false });
    const forkNode = screen.container.querySelector<HTMLElement>('[data-turn-id="f1"]')!;
    const sameRowMainNode = screen.container.querySelector<HTMLElement>('[data-turn-id="u2"]')!;
    const farNode = screen.container.querySelector<HTMLElement>('[data-turn-id="u1"]')!;
    await userEvent.hover(forkNode);
    await vi.waitFor(() => {
      expect(Number(forkNode.style.getPropertyValue("--ex-node-k"))).toBeGreaterThan(0.98);
      expect(Number(sameRowMainNode.style.getPropertyValue("--ex-node-k"))).toBeLessThan(0.75);
      expect(Number(farNode.style.getPropertyValue("--ex-node-k"))).toBeLessThan(0.1);
    });
    const preview = screen.container.querySelector('[data-branch-part="preview"]');
    expect(preview?.getAttribute("data-ex-glass")).toBe("dropdown");
    await expect.element(screen.getByText("Would a CRDT be simpler?")).toBeVisible();
    await expect.element(screen.getByText("CRDT branch")).toBeVisible();
  });

  it("jumps by click and keyboard, moving focus along the tree", async () => {
    await page.viewport(1200, 800);
    const onSelectTurn = vi.fn();
    await using screen = await render(<Host width={900} onSelectTurn={onSelectTurn} />, {
      router: false,
    });
    await userEvent.click(screen.container.querySelector<HTMLElement>('[data-turn-id="a2"]')!);
    expect(onSelectTurn).toHaveBeenLastCalledWith("a2");
    screen.container.querySelector<HTMLElement>('[data-turn-id="u2"]')!.focus();
    // Focus walks the tree row by row: the fork turn shares u2's row on the next lane.
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("data-turn-id")).toBe("f1");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("data-turn-id")).toBe("a2");
    await userEvent.keyboard("{Home}");
    expect(document.activeElement?.getAttribute("data-turn-id")).toBe("u1");
    await userEvent.keyboard("{Enter}");
    expect(onSelectTurn).toHaveBeenLastCalledWith("u1");
  });

  it("hides below a 560px host and returns when the host widens", async () => {
    await page.viewport(1200, 800);
    await using screen = await render(<Host width={520} />, { router: false });
    const rail = screen.container.querySelector<HTMLElement>("[data-branch-rail]")!;
    await expect.element(page.elementLocator(rail)).not.toBeVisible();
    await screen.rerender(<Host width={760} />);
    await expect.element(page.elementLocator(rail)).toBeVisible();
  });
});
