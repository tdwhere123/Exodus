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
