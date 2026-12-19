import * as NodeAssert from "node:assert/strict";

const nav = (page, section) =>
  page.locator(`[data-slot="settings-nav-item"][data-section="${section}"]`);

async function selectSection(page, section) {
  const item = nav(page, section);
  await item.press("Enter");
  await item.and(page.locator('[aria-current="page"]:focus')).waitFor();
  await page.locator(`[data-slot="settings-page"][data-page="${section}"]`).waitFor();
}

async function openGeneral(page) {
  await page.getByTestId("shell-cluster-settings").press("Enter");
  await nav(page, "account").and(page.locator(":focus")).waitFor();
  await selectSection(page, "general");
  return page
    .locator('[data-slot="form-row"]')
    .filter({ hasText: "Confirm before closing active terminals" })
    .getByRole("switch");
}

export async function exerciseSettings({
  openBot,
  initialLink,
  rpcFramePackets,
  withTimeout,
  markStage,
}) {
  markStage("settings-pairing");
  const storage = Promise.withResolvers();
  const unexpected = new Set();
  let openingStorage = false;
  // Observe before navigation so the existing socket is covered. Retain only method names.
  const { page, context } = await openBot(initialLink, (paired, origin) => {
    paired.on("websocket", (socket) => {
      const target = new URL(socket.url());
      if (target.origin !== origin.replace(/^http/, "ws") || target.pathname !== "/ws") return;
      socket.on("framesent", ({ payload }) => {
        for (const packet of rpcFramePackets(payload)) {
          if (packet?._tag !== "Request") continue;
          if (packet.tag === "server.getDatabaseStorage") {
            if (openingStorage) storage.resolve();
            else unexpected.add(packet.tag);
          }
          if (["server.getUsageSummary", "server.getProviderQuotas"].includes(packet.tag)) {
            unexpected.add(packet.tag);
          }
        }
      });
    });
  });

  markStage("settings-general-autosave");
  const confirmation = await openGeneral(page);
  NodeAssert.equal(await confirmation.getAttribute("aria-checked"), "true");
  await confirmation.click();
  await page.locator('[data-slot="settings-page-status"] [data-status="saved"]').waitFor();
  NodeAssert.equal(await confirmation.getAttribute("aria-checked"), "false");

  markStage("settings-section-scroll-and-requests");
  const scroll = page.locator('[data-slot="settings-scroll"]');
  const offset = await scroll.evaluate((node) => node.scrollTop);
  NodeAssert.ok(offset > 0);
  NodeAssert.deepEqual([...unexpected], []);
  openingStorage = true;
  await selectSection(page, "backup");
  await withTimeout(storage.promise, "Storage section did not request database storage");
  openingStorage = false;
  await selectSection(page, "general");
  await page.waitForFunction(
    (expected) => document.querySelector('[data-slot="settings-scroll"]')?.scrollTop === expected,
    offset,
  );
  NodeAssert.equal(await confirmation.getAttribute("aria-checked"), "false");
  NodeAssert.deepEqual([...unexpected], []);

  markStage("settings-escape-focus-return");
  await page.keyboard.press("Escape");
  await page.locator('[data-slot="settings-surface"]').waitFor({ state: "hidden" });
  await page.getByTestId("shell-cluster-settings").and(page.locator(":focus")).waitFor();

  markStage("settings-refresh-readback");
  await page.reload({ waitUntil: "domcontentloaded" });
  const refreshed = await openGeneral(page);
  await refreshed.and(page.locator('[aria-checked="false"]')).waitFor();

  markStage("settings-second-page-readback");
  const second = await context.newPage();
  try {
    await second.emulateMedia({ reducedMotion: "reduce" });
    // Use the already paired origin, never replay the one-time pairing URL.
    await second.goto(initialLink.origin, { waitUntil: "domcontentloaded" });
    const readback = await openGeneral(second);
    await readback.and(second.locator('[aria-checked="false"]')).waitFor();

    markStage("settings-narrow-reduced-motion");
    await second.setViewportSize({ width: 480, height: 800 });
    await selectSection(second, "appearance");
    await selectSection(second, "general");
    const layout = second.locator('[data-slot="settings-layout"]');
    NodeAssert.equal(
      await layout.evaluate((node) => getComputedStyle(node).flexDirection),
      "column",
    );
    NodeAssert.equal(
      await nav(second, "general").evaluate((node) => getComputedStyle(node).transitionDuration),
      "0s",
    );
    await readback.scrollIntoViewIfNeeded();
    NodeAssert.ok(
      await readback.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return (
          box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
        );
      }),
    );
    NodeAssert.equal(await readback.getAttribute("aria-checked"), "false");
    NodeAssert.deepEqual([...unexpected], []);
  } finally {
    await second.close();
  }
}
