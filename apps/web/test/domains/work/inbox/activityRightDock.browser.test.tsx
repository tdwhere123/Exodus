import { useState, useSyncExternalStore, type CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { useActivityRightDock } from "~/domains/work/inbox/activityRightDock";
import {
  bindActivityColumn,
  readActivityDockReserve,
  subscribeActivityColumn,
} from "~/space/layout/activityColumn";
import { CENTER_ACTIVITY_MIN_WIDTH_PX } from "~/space/layout/layoutSizing";
import "~/domains/conversation/timeline/timeline.css";
import "~/domains/interaction/composer/composer.css";
import "~/space/space.css";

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

function OpenColumn({ width }: { readonly width: number }) {
  const { placement } = useActivityRightDock(true);
  const reserve = useSyncExternalStore(
    subscribeActivityColumn,
    readActivityDockReserve,
    () => null,
  );
  return (
    <div data-exodus-shell="">
      <div
        ref={(node) => {
          bindActivityColumn(node);
        }}
        data-ex-activity-column=""
        data-testid="activity-column"
        {...(reserve === null ? {} : { "data-right-dock": "open" })}
        style={{
          position: "relative",
          width,
          height: 760,
          overflow: "hidden",
          ...(reserve === null ? {} : ({ "--ex-right-dock-reserve": reserve } as CSSProperties)),
        }}
      >
        <div
          data-slot="conversation-timeline-stage"
          data-testid="timeline"
          style={{ boxSizing: "border-box", width: "100%", height: "100%" }}
        >
          <div data-slot="conversation-timeline-composer">
            <div data-slot="exodus-composer" data-testid="composer" style={{ height: 48 }} />
          </div>
        </div>
        <p data-testid="dock-width">{placement?.width ?? "closed"}</p>
      </div>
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

const dockWidth = (container: ParentNode) =>
  container.querySelector("[data-testid='dock-width']")?.textContent ?? "";

const timelineContentWidth = (container: ParentNode) => {
  const stage = container.querySelector("[data-testid='timeline']");
  if (!(stage instanceof HTMLElement)) throw new Error("timeline is missing");
  const style = getComputedStyle(stage);
  return (
    stage.clientWidth -
    Number.parseFloat(style.paddingInlineStart) -
    Number.parseFloat(style.paddingInlineEnd)
  );
};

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

  it("keeps a usable timeline when the card is docked and does not reserve one when it cannot", async () => {
    await using wide = await render(<OpenColumn width={1200} />);
    await vi.waitFor(() => {
      expect(dockWidth(wide.container)).toBe("300");
    });
    const wideStage = wide.container.querySelector("[data-testid='timeline']");
    if (!(wideStage instanceof HTMLElement)) throw new Error("timeline is missing");
    expect(getComputedStyle(wideStage).paddingInlineEnd).toBe("328px");
    const wideColumn = columnBox(wide.container);
    expect(timelineContentWidth(wide.container)).toBe(wideColumn.clientWidth - 328);
    expect(timelineContentWidth(wide.container)).toBeGreaterThanOrEqual(
      CENTER_ACTIVITY_MIN_WIDTH_PX,
    );
    const composer = wide.container.querySelector("[data-testid='composer']");
    if (!(composer instanceof HTMLElement)) throw new Error("composer is missing");
    expect(getComputedStyle(composer).maxWidth).toBe("740px");
    const reservedBandLeft = wideColumn.getBoundingClientRect().right - 328;
    expect(composer.getBoundingClientRect().right).toBeLessThanOrEqual(reservedBandLeft + 0.5);

    await using narrow = await render(<OpenColumn width={360} />);
    await vi.waitFor(() => {
      expect(dockWidth(narrow.container)).toBe("closed");
    });
    const column = columnBox(narrow.container);
    expect(readActivityDockReserve()).toBeNull();
    expect(timelineContentWidth(narrow.container)).toBe(column.clientWidth);
  });
});
