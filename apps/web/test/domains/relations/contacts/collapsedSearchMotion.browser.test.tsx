import "~/index.css";
import "~/space/space.css";
import { GTProvider, initializeGT } from "gt-react";
import { MotionConfig } from "motion/react";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const label = "Search neighbors, rooms, and conversations";

function CollapsedRailFixture({ reduced }: { readonly reduced: boolean }) {
  const [collapsed, setCollapsed] = useState(true);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MotionConfig reducedMotion={reduced ? "always" : "never"}>
        <div
          data-exodus-shell=""
          data-ex-reduced-motion={reduced || undefined}
          style={{ width: 920, height: 540, display: "flex" }}
        >
          <div data-ex-space-workspace="">
            <aside data-ex-nav-rail="" data-expanded={!collapsed}>
              <div data-ex-nav-rail-body="">
                <ContactsRail
                  bots={[]}
                  rooms={[]}
                  mainBotId={null}
                  collapsed={collapsed}
                  onRevealSearch={() => setCollapsed(false)}
                  onSelectBot={() => undefined}
                  onSelectRoom={() => undefined}
                />
              </div>
            </aside>
            <div data-ex-workspace-stage="" />
          </div>
        </div>
      </MotionConfig>
    </GTProvider>
  );
}

interface Sample {
  readonly time: number;
  readonly railWidth: number;
  readonly wrapperHeight: number;
  readonly wrapperOpacity: number;
  readonly contactsTop: number;
  readonly iconWidth: number;
  readonly iconHeight: number;
  readonly scaleRatio: number;
  readonly clipPath: string;
  readonly fieldOpacity: number;
  readonly visibleCorners: number;
  readonly focused: boolean;
}

function captureTransition(rail: HTMLElement): Promise<readonly Sample[]> {
  return new Promise((resolve) => {
    const frames: Sample[] = [];
    let framesLeft = 90;
    let settledFrames = 0;
    let start = 0;
    const frame = (time: number) => {
      const wrapper = rail.querySelector<HTMLElement>('[data-relation="contacts-search"]');
      const field = rail.querySelector<HTMLElement>('[data-slot="expandable-search-field"]');
      const icon = field?.querySelector<SVGSVGElement>('[data-slot="expandable-search-icon"] svg');
      const input = field?.querySelector<HTMLInputElement>('input[type="search"]');
      const list = rail.querySelector<HTMLElement>('[data-relation="contacts-scroll"]');
      const railRect = rail.getBoundingClientRect();
      const railWidth = railRect.width;
      if (wrapper && field && icon && input && list) {
        if (!start) start = time;
        const iconRect = icon.getBoundingClientRect();
        const matrix = icon.getScreenCTM();
        const style = getComputedStyle(field);
        const corners = [
          [iconRect.left + 1, iconRect.top + 1],
          [iconRect.right - 1, iconRect.top + 1],
          [iconRect.left + 1, iconRect.bottom - 1],
          [iconRect.right - 1, iconRect.bottom - 1],
        ] as const;
        const visibleCorners = corners.filter(([x, y]) =>
          field.contains(document.elementFromPoint(x, y)),
        ).length;
        frames.push({
          time: Math.round(time - start),
          railWidth,
          wrapperHeight: wrapper.getBoundingClientRect().height,
          wrapperOpacity: Number(getComputedStyle(wrapper).opacity),
          contactsTop: list.getBoundingClientRect().top - railRect.top,
          iconWidth: iconRect.width,
          iconHeight: iconRect.height,
          scaleRatio: matrix ? Math.hypot(matrix.a, matrix.b) / Math.hypot(matrix.c, matrix.d) : 0,
          clipPath: style.clipPath,
          fieldOpacity: Number(style.opacity),
          visibleCorners,
          focused: document.activeElement === input,
        });
        const settled = railWidth === 248 && style.clipPath === "none";
        settledFrames = settled ? settledFrames + 1 : 0;
      }
      if (--framesLeft <= 0 || settledFrames === 2) resolve(frames);
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

it.each(["pointer", "keyboard-reduced"] as const)(
  "keeps the contact list fixed and glyph square while opening search (%s)",
  async (mode) => {
    const reduced = mode === "keyboard-reduced";
    await using screen = await render(<CollapsedRailFixture reduced={reduced} />);
    const rail = screen.container.querySelector<HTMLElement>("[data-ex-nav-rail]")!;
    const trigger = screen.getByRole("button", { name: label });
    await expect.element(trigger).toBeVisible();
    expect(rail.getBoundingClientRect().width).toBe(54);
    const list = rail.querySelector<HTMLElement>('[data-relation="contacts-scroll"]')!;
    const initialContactsTop = list.getBoundingClientRect().top - rail.getBoundingClientRect().top;

    const observations = captureTransition(rail);
    if (reduced) {
      (trigger.element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{Enter}");
    } else {
      await trigger.click();
    }
    const search = screen.getByRole("searchbox", { name: label });
    await expect.element(search).toHaveFocus();
    const frames = await observations;
    const last = frames.at(-1);
    expect(last?.railWidth).toBe(248);
    expect(last?.visibleCorners).toBe(4);
    expect(last?.focused).toBe(true);
    expect(frames.length).toBeGreaterThan(1);
    for (const frame of frames) {
      expect(frame.iconWidth).toBeCloseTo(14);
      expect(frame.iconHeight).toBeCloseTo(14);
      expect(frame.scaleRatio).toBeCloseTo(1);
      expect(frame.contactsTop, `contacts top at ${frame.time}ms`).toBeCloseTo(initialContactsTop);
      expect(frame.wrapperHeight).toBeCloseTo(38);
    }
    if (reduced) {
      expect(
        frames.every(
          ({ clipPath, fieldOpacity, railWidth, visibleCorners }) =>
            clipPath === "none" && fieldOpacity === 1 && railWidth === 248 && visibleCorners === 4,
        ),
      ).toBe(true);
    } else {
      // Transition the search field, not the rail's layout, so nearby content reflows once.
      expect(frames.every(({ railWidth }) => railWidth === 248)).toBe(true);
    }
    await search.fill("sample");
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
    await expect.element(search).not.toBeInTheDocument();
    expect(list.getBoundingClientRect().top - rail.getBoundingClientRect().top).toBeCloseTo(
      initialContactsTop,
    );
  },
);
