import "../../src/index.css";
import "../../src/shell/shell.css";

import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../render";
import { ExodusShell } from "~/shell/ExodusShell";
import { OfflineNotice } from "~/shell/OfflineNotice";
import { createSpaceStore } from "~/space/spaceStore";

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

it("shows the offline notice in the top bar while offline and removes it when the network returns", async () => {
  await page.viewport(1440, 900);
  const store = createSpaceStore({ storage: null });
  try {
    await using screen = await render(
      <ExodusShell store={store} topBarStatusSlot={<OfflineNotice />}>
        <main>Alpha conversation</main>
      </ExodusShell>,
    );
    const notice = screen.getByTestId("shell-offline-notice");
    await expect.element(notice).not.toBeInTheDocument();

    setOnline(false);
    await expect.element(notice).toBeVisible();
    await expect.element(notice).toHaveTextContent("Offline");
    await expect.element(screen.getByText("Alpha conversation")).toBeVisible();

    setOnline(true);
    await expect.element(notice).not.toBeInTheDocument();
  } finally {
    setOnline(true);
    store.dispose();
  }
});
