import "~/index.css";

import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ExodusDebugBar } from "~/observability/debug/ExodusDebugBar";
import type { ExodusDebugInspectorController } from "~/observability/debug/exodusDebugTypes";
import { ExodusShell } from "~/shell/ExodusShell";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { createSpaceStore } from "~/space/spaceStore";
import { mainId } from "../../domains/conversation/conversationWorkspace.test-fixtures";
import { render } from "../../render";

const controller = {
  status: "ready",
  errorMessage: null,
  bots: [],
  rooms: [],
  projects: [],
  selectedBotId: null,
  selectedRoomId: null,
  selectedProjectId: null,
  environmentId: null,
  observation: {
    refreshing: false,
    refresh: async () => {},
    health: {
      subscriptions: [],
      coverageCounts: { complete: 0, partial: 0, historyGap: 0 },
      suppressed: { withheldRulePaused: 0, suppressedOffline: 0, suppressedQuota: 0 },
    },
  },
  physicalResource: { status: "healthy", containment: "none" },
  telemetry: {
    latestCompletedRunId: null,
    mainBinding: null,
    pointerVersion: null,
    activeThreadRunId: null,
  },
  actions: {
    busyCommand: null,
    lastError: null,
    lastReceipt: null,
    canCreateFork: false,
    canSwitchSegment: false,
    canRestartSegment: false,
    triggerFork: async () => {},
    triggerSegmentSwitch: async () => {},
    triggerSegmentRestart: async () => {},
  },
  persona: { status: "idle", loadedBotId: null, refreshCurrent: async () => {} },
  evidence: { query: async () => {} },
  onSelectBotId: () => {},
  onSelectRoomId: () => {},
  onSelectProjectId: () => {},
} as unknown as ExodusDebugInspectorController;

const BOTTOM_BUTTONS = [
  "shell-cluster-profile",
  "shell-cluster-settings",
  "shell-cluster-capabilities",
] as const;

function intersects(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

describe("ExodusDebugBar sidebar clearance", () => {
  it.each([
    [1440, 900],
    [1100, 780],
  ] as const)(
    `keeps the rail's bottom buttons uncovered at %ix%i with the sidebar expanded or collapsed`,
    async (width, height) => {
      await page.viewport(width, height);
      const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
      await using screen = await render(
        <GTProvider locale="en" translations={{ en: {} }}>
          <div style={{ height: "100vh", width: "100vw" }}>
            <ExodusShell
              store={store}
              theme="ember"
              activeConversationId={mainId}
              onSettingsOpenChange={() => {}}
              onOpenCapabilities={() => {}}
              onOpenProfile={() => {}}
            />
            <ExodusDebugBar controller={controller} defaultExpanded={false} />
          </div>
        </GTProvider>,
        { router: false },
      );
      const rail = () => screen.container.querySelector("[data-ex-nav-rail]")!;
      const debugBar = () => screen.getByTestId("exodus-debug-bar").element();
      await vi.waitFor(() =>
        expect(
          screen.container.querySelector("[data-testid=shell-cluster-settings]"),
        ).not.toBeNull(),
      );

      const expectBottomButtonsClear = async (navigation: "true" | "false") => {
        await vi.waitFor(() => expect(rail().getAttribute("data-expanded")).toBe(navigation));
        for (const debugExpanded of [false, true]) {
          if (debugExpanded) {
            await screen.getByRole("button", { name: "Expand debug bar" }).click();
          }
          await expect
            .element(screen.getByTestId("exodus-debug-bar"))
            .toHaveAttribute("data-expanded", String(debugExpanded));
          const bar = debugBar().getBoundingClientRect();
          const railBox = rail().getBoundingClientRect();
          if (navigation === "false") {
            expect(bar.left).toBeGreaterThanOrEqual(railBox.right);
          }
          expect(bar.right).toBeLessThanOrEqual(window.innerWidth);
          for (const id of BOTTOM_BUTTONS) {
            const button = screen.container.querySelector<HTMLElement>(`[data-testid=${id}]`)!;
            const box = button.getBoundingClientRect();
            expect(box.width).toBeGreaterThan(0);
            expect(intersects(bar, box), `${id} overlaps debug bar`).toBe(false);
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            );
            expect(button.contains(hit), `${id} is covered by ${hit?.outerHTML.slice(0, 80)}`).toBe(
              true,
            );
          }
        }
        await screen.getByRole("button", { name: "Collapse debug bar" }).click();
      };

      await expectBottomButtonsClear("true");
      await screen.getByRole("button", { name: "Collapse navigation", exact: true }).click();
      await expectBottomButtonsClear("false");
      await screen.getByRole("button", { name: "Expand navigation", exact: true }).click();
      await expectBottomButtonsClear("true");
    },
  );
});
