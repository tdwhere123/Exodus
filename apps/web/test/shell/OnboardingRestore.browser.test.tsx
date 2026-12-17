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
