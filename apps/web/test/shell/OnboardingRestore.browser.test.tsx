import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { OnboardingFlow } from "~/domains/relations/onboarding/OnboardingFlow";
import { SettingsFocusBoundary } from "~/domains/settings/focus/SettingsFocusBoundary";
import { SettingsJumpContext } from "~/domains/settings/navigation/SettingsJumpTarget";
import { BackupSettingsSection } from "~/domains/settings/sections/BackupSettingsSection";
import { ExodusShell } from "~/shell/ExodusShell";
import { useWorkspaceSurfaceNavigation } from "~/shell/workspace/useWorkspaceSurfaceNavigation";
import { render } from "../render";
import "~/index.css";

it("keeps the usual title bar above a fullscreen paper surface during onboarding", async () => {
  const view = (welcome: boolean) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ExodusShell theme="grove" onboardingMode={welcome}>
        {welcome ? <OnboardingFlow defaultStep="model" /> : <div />}
      </ExodusShell>
    </GTProvider>
  );
  await using screen = await render(view(true), { router: false });
  const desktop = screen.container.querySelector("[data-ex-desktop]")!;
  const checkPaper = () => {
    const flow = desktop.querySelector('[data-slot="onboarding-flow"]')!;
    const body = desktop.querySelector("[data-ex-shell-body]")!;
    const top = desktop.querySelector("[data-ex-shell-topbar]")!;
    expect(getComputedStyle(flow).backgroundImage).toContain("paper-fiber");
    expect(getComputedStyle(desktop).backgroundImage).not.toContain("paper-fiber");
    expect(getComputedStyle(top).backgroundImage).not.toContain("paper-fiber");
    const bounds = flow.getBoundingClientRect();
    const frame = body.getBoundingClientRect();
    expect(bounds.top).toBeCloseTo(top.getBoundingClientRect().bottom);
    expect(bounds.left - frame.left).toBeCloseTo(8);
    expect(frame.right - bounds.right).toBeCloseTo(8);
    expect(frame.bottom - bounds.bottom).toBeCloseTo(8);
    const center = getComputedStyle(flow.querySelector('[data-slot="onboarding-center"]')!);
    expect(center.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(center.boxShadow).toBe("none");
  };
  checkPaper();
  await screen.getByRole("button", { name: /Create Bot without model/ }).click();
  checkPaper();
  await screen.rerender(view(false));
  expect(getComputedStyle(desktop).backgroundImage).not.toContain("paper-fiber");
});

it("opens only the restore form from onboarding and returns to the original Bot draft", async () => {
  const actions = { create: vi.fn(), verify: vi.fn() };
  function FirstLaunch() {
    const { settingsRoute, setSettingsSection, shellSurfaceProps } = useWorkspaceSurfaceNavigation(
      EnvironmentId.make("first-launch"),
      true,
    );
    return (
      <ExodusShell
        {...shellSurfaceProps}
        renderSettingsOverlay={() =>
          settingsRoute && typeof settingsRoute === "object" ? (
            <SettingsFocusBoundary onClose={() => setSettingsSection(null)}>
              <SettingsJumpContext value={settingsRoute}>
                <BackupSettingsSection actions={actions} environmentLabel="Local host" />
              </SettingsJumpContext>
            </SettingsFocusBoundary>
          ) : null
        }
      >
        <OnboardingFlow
          defaultStep="model"
          onRestoreBackup={() => setSettingsSection({ section: "backup", row: "restore-archive" })}
        />
      </ExodusShell>
    );
  }
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 420, height: 620 }}>
        <FirstLaunch />
      </div>
    </GTProvider>,
    { router: false },
  );
  const skip = screen.getByRole("button", { name: /Create Bot without model/ });
  await skip.click();
  const name = screen.getByLabelText("Name", { exact: true });
  await name.fill("Mira");
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  const restore = screen.getByRole("button", { name: "Restore from backup" });
  await restore.click();
  await expect.element(screen.getByLabelText("Backup archive path")).toBeVisible();
  await expect.element(screen.getByText("Verify and restore", { exact: true })).toHaveFocus();
  expect(screen.container.querySelectorAll('[data-slot="backup-action"][open]')).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await expect.element(restore).toHaveFocus();
  await skip.click();
  await expect.element(name).toHaveValue("Mira");
  expect(actions.verify).not.toHaveBeenCalled();
  expect(actions.create).not.toHaveBeenCalled();
});
