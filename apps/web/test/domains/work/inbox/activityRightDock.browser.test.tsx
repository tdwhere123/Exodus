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

function BareColumn() {
  const { placement } = useActivityRightDock(true);
  return (
    <div
      ref={(node) => {
        bindActivityColumn(node);
      }}
      data-testid="activity-column"
      style={{ position: "relative", width: 1200, height: 760, overflow: "hidden" }}
    >
      <p data-testid="dock-height">{placement?.height ?? "closed"}</p>
    </div>
  );
}

function NarrowColumn() {
  const { placement } = useActivityRightDock(true);
  return (
    <div
      ref={(node) => {
        bindActivityColumn(node);
      }}
      data-testid="activity-column"
      style={{ position: "relative", width: 360, height: 760, overflow: "hidden" }}
    >
      <header data-slot="conversation-header" style={{ height: 48 }} />
      <p data-testid="dock-width">{placement?.width ?? "closed"}</p>
      <p data-testid="dock-right">{placement?.right ?? "closed"}</p>
    </div>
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

  it("measures a wide column when neither the header nor the composer is mounted", async () => {
    await using screen = await render(<BareColumn />);
    await vi.waitFor(() => {
      expect(dockHeight(screen.container)).not.toBe("closed");
    });
    expect(Number(dockHeight(screen.container))).toBeGreaterThan(0);
  });

  it("keeps a gap on a narrow column instead of covering it", async () => {
    await using screen = await render(<NarrowColumn />);
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-testid='dock-width']")?.textContent).not.toBe(
        "closed",
      );
    });
    const column = columnBox(screen.container);
    const width = Number(screen.container.querySelector("[data-testid='dock-width']")?.textContent);
    const right = Number(screen.container.querySelector("[data-testid='dock-right']")?.textContent);
    expect(width).toBeGreaterThan(0);
    expect(column.clientWidth - width - right).toBeGreaterThan(0);
  });
});
