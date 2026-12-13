import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../render";
import { GalleryPage } from "~/gallery/GalleryPage";
import { isGalleryBuildEnabled, isGalleryPathname } from "~/gallery/galleryGate";
import { EXODUS_THEME_IDS } from "~/ui/theme";

function fullViewportContainer() {
  const container = document.createElement("div");
  container.style.width = "100vw";
  container.style.height = "100vh";
  return container;
}

function captureBrowserErrors(): {
  readonly errors: string[];
  readonly [Symbol.dispose]: () => void;
} {
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => {
    errors.push(event.message);
  };
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
    originalConsoleError(...args);
  };
  window.addEventListener("error", onError);
  return {
    errors,
    [Symbol.dispose]: () => {
      window.removeEventListener("error", onError);
      console.error = originalConsoleError;
    },
  };
}

describe("Space gallery browser verification", () => {
  it("preloads only offline Inter Latin and the primary Chinese slice on a cold gallery mount", async ({
    onTestFinished,
  }) => {
    await page.viewport(1440, 900);
    const fontRequests: URL[] = [];
    const observer = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) {
        const url = new URL(entry.name);
        if (url.pathname.endsWith(".woff2")) fontRequests.push(url);
      }
    });
    observer.observe({ type: "resource" });
    onTestFinished(() => observer.disconnect());
    await using screen = await render(<GalleryPage />, { container: fullViewportContainer() });
    await expect.element(screen.getByText("中文正文，工作与生活。")).toBeVisible();
    await document.fonts.ready;
    const preloads = [
      ...document.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="font"]'),
    ];
    expect(preloads).toHaveLength(2);
    expect(preloads.map((link) => link.type)).toEqual(["font/woff2", "font/woff2"]);
    expect(
      preloads.every(
        (link) => link.hasAttribute("crossorigin") && link.crossOrigin !== "use-credentials",
      ),
    ).toBe(true);
    expect(preloads.map((link) => link.href)).toEqual([
      expect.stringContaining("inter-latin-wght-normal"),
      expect.stringContaining("noto-sans-sc-0"),
    ]);
    await expect
      .poll(() => fontRequests.map((url) => url.href))
      .toEqual(expect.arrayContaining(preloads.map((link) => link.href)));
    expect(fontRequests.filter((url) => url.origin !== location.origin)).toEqual([]);
    expect(new Set(fontRequests.map((url) => url.pathname.split("/").at(-1)))).toEqual(
      new Set([
        "MiSansVF.16240990c6f7f7dd.0.woff2",
        "MiSansVF.1fa3a293a561985c.1.woff2",
        "MiSansVF.3ee7f36171786397.50.woff2",
        "inter-latin-wght-normal.woff2",
        "noto-sans-sc-0.woff2",
        "jetbrains-mono-latin-wght-normal.woff2",
      ]),
    );

    const extendedSample = screen.getByText(/^书房纸面保持克制/u);
    await expect.element(extendedSample).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Extended Chinese sample" }).click();
    await expect.element(extendedSample).toBeVisible();
    await expect
      .poll(() => fontRequests.some((url) => /\/noto-sans-sc-[1-9]\d*\.woff2$/u.test(url.pathname)))
      .toBe(true);
  });

  it("limits the development gallery gate to the exact path segment", () => {
    expect(isGalleryBuildEnabled()).toBe(true);
    expect(isGalleryPathname("/_gallery")).toBe(true);
    expect(isGalleryPathname("/_gallery/specimen")).toBe(true);
    expect(isGalleryPathname("/_gallery-evil")).toBe(false);
  });

  it("renders exhibit titles, controls and shell chrome in the selected locale", async () => {
    await page.viewport(1440, 900);
    await using screen = await render(<GalleryPage />, { container: fullViewportContainer() });
    await expect
      .element(screen.getByRole("heading", { name: "Space & Shell Skeleton" }))
      .toBeVisible();
    await screen.getByTestId("gallery-locale-zh").click();
    await expect.element(screen.getByRole("heading", { name: "Exodus 组件画廊" })).toBeVisible();
    for (const name of ["空间与外壳", "12 位邻居的透明 WebP 头像", "排版、图标与毛玻璃"]) {
      await expect.element(screen.getByRole("heading", { name })).toBeVisible();
    }
    await expect.element(screen.getByRole("button", { name: "打开文件临时层" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "折叠导航" })).toBeVisible();
    await expect.element(screen.getByText("会话 main", { exact: true }).first()).toBeVisible();
    await screen.getByTestId("gallery-locale-en").click();
    await expect
      .element(screen.getByRole("heading", { name: "Space & Shell Skeleton" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Push file layer" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Collapse navigation" })).toBeVisible();
  });

  it("renders GalleryPage across all four themes and five states with zero console errors", async () => {
    using errorCapture = captureBrowserErrors();
    await page.viewport(1440, 900);

    await using screen = await render(<GalleryPage />, { container: fullViewportContainer() });

    const root = screen.container.querySelector("[data-exodus-shell]") as HTMLElement;
    expect(root.getAttribute("data-exodus-theme")).toBe("grove");

    for (const themeId of EXODUS_THEME_IDS) {
      await userEvent.click(screen.getByTestId(`gallery-theme-${themeId}`));
      await vi.waitFor(() => {
        expect(root.getAttribute("data-exodus-theme")).toBe(themeId);
      });
    }

    for (const stateId of ["normal", "loading", "empty", "error", "interactive"] as const) {
      await userEvent.click(screen.getByTestId(`gallery-state-${stateId}`));
      if (stateId === "normal" || stateId === "interactive") {
        await expect.element(screen.getByTestId("gallery-exhibit-neighbor-avatars")).toBeVisible();
        const tiles = screen.container.querySelectorAll("[data-ex-avatar-tile]");
        expect(tiles.length).toBe(12);
      }
    }

    expect(errorCapture.errors).toEqual([]);
  });
});
