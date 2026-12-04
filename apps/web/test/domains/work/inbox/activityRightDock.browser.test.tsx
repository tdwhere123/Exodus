import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { useActivityRightDock } from "~/domains/work/inbox/activityRightDock";
import { bindActivityColumn } from "~/space/layout/activityColumn";

import { render } from "../../../render";

function ActivityColumn({
  composerHeight,
  showComposer,
}: {
  readonly composerHeight: number;
  readonly showComposer: boolean;
}) {
  const { placement } = useActivityRightDock(true);
  return (
    <div
      ref={(node) => {
        bindActivityColumn(node);
      }}
      data-testid="activity-column"
      style={{ position: "relative", width: 1200, height: 760, overflow: "hidden" }}
    >
      <header data-slot="conversation-header" style={{ height: 48 }} />
      {showComposer ? (
        <div
          data-slot="conversation-timeline-composer"
          style={{ position: "absolute", right: 0, bottom: 0, left: 0, height: composerHeight }}
        />
      ) : null}
      <p data-testid="dock-height">{placement?.height ?? "closed"}</p>
    </div>
  );
}

function GrowingComposer() {
  const [composerHeight, setComposerHeight] = useState(72);
  return (
    <>
      <button type="button" onClick={() => setComposerHeight(240)}>
        Grow composer
      </button>
      <ActivityColumn composerHeight={composerHeight} showComposer />
    </>
  );
}

function LateComposer() {
  const [showComposer, setShowComposer] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setShowComposer(true)}>
        Mount composer
      </button>
      <ActivityColumn composerHeight={220} showComposer={showComposer} />
    </>
  );
}

const columnBox = (container: ParentNode) => {
  const column = container.querySelector("[data-testid='activity-column']");
  if (!(column instanceof HTMLElement)) throw new Error("activity column is missing");
  return column;
};

const dockHeight = (container: ParentNode) =>
  container.querySelector("[data-testid='dock-height']")?.textContent ?? "";

describe("activity right dock placement", () => {
  it("shrinks the open card when the composer grows and the column does not", async () => {
    await using screen = await render(<GrowingComposer />);
    await vi.waitFor(() => {
      expect(dockHeight(screen.container)).not.toBe("closed");
    });
    const before = Number(dockHeight(screen.container));
    const column = columnBox(screen.container);
    const width = column.clientWidth;
    const height = column.clientHeight;

    await screen.getByRole("button", { name: "Grow composer" }).click();

    await vi.waitFor(() => {
      expect(Number(dockHeight(screen.container))).toBeLessThan(before - 100);
    });
    expect(column.clientWidth).toBe(width);
    expect(column.clientHeight).toBe(height);
  });

  it("rebinds when the composer mounts after the card is open", async () => {
    await using screen = await render(<LateComposer />);
    await vi.waitFor(() => {
      expect(dockHeight(screen.container)).not.toBe("closed");
    });
    const before = Number(dockHeight(screen.container));
    const column = columnBox(screen.container);
    const height = column.clientHeight;

    await screen.getByRole("button", { name: "Mount composer" }).click();

    await vi.waitFor(() => {
      expect(Number(dockHeight(screen.container))).toBeLessThan(before - 100);
    });
    expect(column.clientHeight).toBe(height);
  });
});
