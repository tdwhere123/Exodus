import "../conversation.test.css";
import { injectHtmlRenderBootstrap } from "@exodus/shared/htmlRender";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, type Screen } from "../../../render";

import { HtmlRenderDialog } from "~/domains/conversation/html-frame/HtmlRenderDialog";
import { HtmlRenderFrame } from "~/domains/conversation/html-frame/HtmlRenderFrame";

const sizeChanged = (height: number) => ({
  jsonrpc: "2.0",
  method: "ui/notifications/size-changed",
  params: { height },
});

describe("HtmlRenderFrame", () => {
  it("reports leaving full screen when it unmounts while expanded", async () => {
    const onFullscreenChange = vi.fn();
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        src="about:blank"
        onFullscreenChange={onFullscreenChange}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(true);

    await screen.unmount();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(false);
  });

  it("reopens at the page height it last measured", async () => {
    using page = (() => {
      const html = `<script>parent.postMessage(${JSON.stringify(sizeChanged(1500))}, "*");</script>`;
      const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    })();
    const frameHeight = (screen: Screen) =>
      screen.getByTitle("Mockup").element().parentElement?.style.height;

    {
      await using first = await render(
        <HtmlRenderFrame
          htmlRender={{ attachmentId: "measured", title: "Mockup", height: 200 }}
          src={page.url}
        />,
      );
      await vi.waitFor(() => expect(frameHeight(first)).toBe("1500px"));
    }

    // A page that never reports its height, so only the remembered measurement can size the frame.
    await using second = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "measured", title: "Mockup", height: 200 }}
        src="about:blank"
      />,
    );
    expect(frameHeight(second)).toBe("1500px");
  });

  it("shows an html_render body at the default size and when expanded", async () => {
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><head></head><body><p id="copy">方案对比</p><script>
        document.getElementById("copy").addEventListener("click", function () {
          parent.postMessage({ clicked: "drawn" }, "*");
        });
      </script></body>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "728px";
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "compare", title: "方案对比", height: 320 }}
        src={src}
      />,
      { container },
    );

    const drawn = () =>
      new Promise<void>((resolve) => {
        window.addEventListener("message", function onMessage(event) {
          if (event.data?.clicked !== "drawn") return;
          window.removeEventListener("message", onMessage);
          resolve();
        });
      });

    const atDefaultSize = drawn();
    await page.frameLocator(screen.getByTitle("方案对比")).getByText("方案对比").click();
    await atDefaultSize;
    expect(screen.container.querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
    const box = screen.container.querySelector(".group\\/html-render");
    expect(box).toBeInstanceOf(HTMLElement);
    expect((box as HTMLElement).style.height).not.toBe("");
    expect((box as HTMLElement).getBoundingClientRect().height).toBeGreaterThanOrEqual(80);

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    const expanded = drawn();
    await page.frameLocator(dialog.getByTitle("方案对比")).getByText("方案对比").click();
    await expanded;
    expect(dialog.element().querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
  });

  it("keeps a textless form visible and expandable", async () => {
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><head></head><body><form>
        <input aria-label="Name">
        <button type="button" aria-label="Save"></button>
      </form></body>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "728px";
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "form", title: "Form", height: 320 }}
        src={src}
      />,
      { container },
    );

    const frame = page.frameLocator(screen.getByTitle("Form"));
    await frame.getByRole("button", { name: "Save" }).click();
    await frame.getByRole("textbox", { name: "Name" }).click();
    expect(screen.container.querySelector('[data-slot="html-render-unavailable"]')).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await page
      .frameLocator(dialog.getByTitle("Form"))
      .getByRole("button", { name: "Save" })
      .click();
    expect(dialog.element().querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
  });

  it("shows content a script mounts after load and still expands it", async () => {
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><head></head><body><script>
        addEventListener("load", function () {
          setTimeout(function () {
            var p = document.createElement("p");
            p.textContent = "mounted later";
            document.body.appendChild(p);
          }, 50);
        });
      </script></body>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "728px";
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "late", title: "Late", height: 320 }}
        src={src}
      />,
      { container },
    );

    await page.frameLocator(screen.getByTitle("Late")).getByText("mounted later").click();
    expect(screen.container.querySelector("iframe")).toBeInstanceOf(HTMLIFrameElement);
    expect(screen.container.querySelector('[data-slot="html-render-unavailable"]')).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await page.frameLocator(dialog.getByTitle("Late")).getByText("mounted later").click();
    expect(dialog.element().querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
  });

  it("replaces an empty document with a failure instead of a tall blank frame", async () => {
    const html = injectHtmlRenderBootstrap("<!doctype html><head></head><body></body></html>");
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "728px";
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "blank", title: "Blank", height: 900 }}
        src={src}
      />,
      { container },
    );

    await expect.element(screen.getByText("This page has nothing to show.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open full screen" })).toBeVisible();
    const frame = screen.container.querySelector("iframe");
    const box = screen.container.querySelector(".group\\/html-render");
    expect(frame).toBeInstanceOf(HTMLIFrameElement);
    expect(box).toBeInstanceOf(HTMLElement);
    expect((frame as HTMLIFrameElement).clientWidth).toBeGreaterThan(
      (box as HTMLElement).clientWidth * 0.9,
    );
    expect((box as HTMLElement).style.height).toBe("");
    expect((box as HTMLElement).getBoundingClientRect().height).toBeLessThan(160);
  });

  it("replaces a failed load with a failure instead of a tall blank frame", async () => {
    const src = URL.createObjectURL(new Blob(["<p>kept</p>"], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "broken", title: "Broken", height: 900 }}
        src={src}
      />,
    );
    const frame = screen.getByTitle("Broken").element() as HTMLIFrameElement;
    await vi.waitFor(() => expect(frame.style.colorScheme).toBeTruthy());
    frame.dispatchEvent(new Event("error"));

    await expect.element(screen.getByText(/Unable to load/)).toBeVisible();
    expect(screen.container.querySelector("iframe")).toBeNull();
    const box = screen.container.querySelector(".group\\/html-render");
    expect((box as HTMLElement).style.height).toBe("");
    expect((box as HTMLElement).getBoundingClientRect().height).toBeLessThan(160);
  });

  it("shows an empty expanded document as a failure instead of a tall canvas", async () => {
    const html = injectHtmlRenderBootstrap("<!doctype html><head></head><body></body></html>");
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using _screen = await render(
      <HtmlRenderDialog
        src={src}
        htmlRender={{ attachmentId: "blank-expanded", title: "Blank page", height: 900 }}
        onClose={() => undefined}
      />,
    );

    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("This page has nothing to show.")).toBeVisible();
    const frame = dialog.element().querySelector("iframe");
    const notice = dialog.element().querySelector('[data-slot="html-render-unavailable"]');
    expect(frame).toBeInstanceOf(HTMLIFrameElement);
    expect(notice).toBeInstanceOf(HTMLElement);
    expect((frame as HTMLIFrameElement).clientWidth).toBeGreaterThan(320);
    expect((notice as HTMLElement).parentElement?.getBoundingClientRect().height).toBeLessThan(200);
  });

  it("clears an empty notice for a responsive chart that is hidden in a narrow viewport", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><head><style>
      svg.chart { display: none; width: 480px; height: 160px; }
      @media (min-width: 321px) { svg.chart { display: block; } }
    </style></head><body><script>
      addEventListener("load", function () {
        setTimeout(function () {
          var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          svg.setAttribute("class", "chart");
          svg.setAttribute("role", "img");
          svg.setAttribute("aria-label", "Chart");
          document.body.appendChild(svg);
        }, 400);
      });
    </script></body>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "728px";
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "chart", title: "Chart page", height: 900 }}
        src={src}
      />,
      { container },
    );

    await expect.element(screen.getByText("This page has nothing to show.")).toBeVisible();
    const frame = screen.getByTitle("Chart page").element() as HTMLIFrameElement;
    const box = screen.container.querySelector(".group\\/html-render") as HTMLElement;
    expect(frame.clientWidth).toBeGreaterThan(box.clientWidth * 0.9);
    await expect.element(screen.getByRole("button", { name: "Open full screen" })).toBeVisible();

    await page
      .frameLocator(screen.getByTitle("Chart page"))
      .getByRole("img", { name: "Chart" })
      .click();
    expect(screen.container.querySelector('[data-slot="html-render-unavailable"]')).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await page
      .frameLocator(dialog.getByTitle("Chart page"))
      .getByRole("img", { name: "Chart" })
      .click();
    expect(dialog.element().querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
  });

  it("reveals an existing responsive SVG without remounting after a narrow preview widens", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><head><style>
      svg.chart { display: none; width: 240px; height: 100px; }
      @media (min-width: 600px) { svg.chart { display: block; } }
    </style></head><body>
      <svg class="chart" role="img" aria-label="Diagram" viewBox="0 0 240 100">
        <rect x="10" y="10" width="90" height="80" fill="#3566a6" />
        <rect x="125" y="10" width="90" height="80" fill="#437f65" />
      </svg>
    </body>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "440px";
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "responsive-resize", title: "Responsive diagram", height: 300 }}
        src={src}
      />,
      { container },
    );

    const preview = screen.getByTitle("Responsive diagram");
    const notice = screen.getByText("This page has nothing to show.");
    await expect.element(notice).toBeVisible();
    const frame = preview.element() as HTMLIFrameElement;
    const originalWindow = frame.contentWindow;
    let reloads = 0;
    frame.addEventListener(
      "load",
      () => {
        reloads += 1;
      },
      { once: true },
    );
    expect(frame.clientWidth).toBeLessThan(600);
    expect(frame.style.visibility).toBe("hidden");

    container.style.width = "728px";
    await vi.waitFor(() => expect(frame.clientWidth).toBeGreaterThanOrEqual(600));
    await expect.element(notice).not.toBeInTheDocument();
    expect(preview.element()).toBe(frame);
    expect(frame.contentWindow).toBe(originalWindow);
    expect(frame.style.visibility).not.toBe("hidden");
    expect(reloads).toBe(0);
    await page.frameLocator(preview).getByRole("img", { name: "Diagram" }).click();

    await page.viewport(1280, 800);
    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    const dialog = page.getByRole("dialog");
    const expandedPreview = dialog.getByTitle("Responsive diagram");
    await expect.element(expandedPreview).toBeVisible();
    await vi.waitFor(() =>
      expect((expandedPreview.element() as HTMLIFrameElement).clientWidth).toBeGreaterThanOrEqual(
        600,
      ),
    );
    await page.frameLocator(expandedPreview).getByRole("img", { name: "Diagram" }).click();
    expect(dialog.element().querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
  });

  it("shows a semantic CSS-painted figure inline and in fullscreen", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><head><style>
      .diagram { width: 240px; height: 100px; background: linear-gradient(90deg, #3b6ba7, #509474); }
    </style></head><body>
      <div class="diagram" role="img" aria-label="Colored diagram"></div>
    </body>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "420px";

    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "css-figure", title: "CSS figure", height: 320 }}
        src={src}
      />,
      { container },
    );
    const inline = screen.getByTitle("CSS figure");
    await vi.waitFor(() =>
      expect((inline.element() as HTMLIFrameElement).style.colorScheme).toBeTruthy(),
    );
    await page.frameLocator(inline).getByRole("img", { name: "Colored diagram" }).click();
    expect((inline.element() as HTMLIFrameElement).style.visibility).not.toBe("hidden");
    expect(screen.container.querySelector('[data-slot="html-render-unavailable"]')).toBeNull();

    await page.viewport(1024, 720);
    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    const dialog = page.getByRole("dialog");
    const expanded = dialog.getByTitle("CSS figure");
    await page.frameLocator(expanded).getByRole("img", { name: "Colored diagram" }).click();
    expect(dialog.element().querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
  });

  it("keeps a sized but transparent semantic figure as a compact empty notice", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><head><style>
      .transparent { width: 240px; height: 100px; background: transparent; }
      .transparent-gradient {
        width: 240px; height: 100px; background: linear-gradient(transparent, rgba(10, 20, 30, 0));
      }
      .hidden-figure {
        width: 240px; height: 100px; visibility: hidden;
        background: linear-gradient(90deg, #3b6ba7, #509474);
      }
    </style></head><body>
      <div class="transparent" role="img" aria-label="Transparent figure"></div>
      <div class="transparent-gradient" role="img" aria-label="Transparent gradient"></div>
      <div class="hidden-figure" role="img" aria-label="Hidden figure"></div>
    </body>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "empty-css-figure", title: "Blank figures", height: 900 }}
        src={src}
      />,
    );

    await expect.element(screen.getByText("This page has nothing to show.")).toBeVisible();
    const frame = screen.getByTitle("Blank figures").element() as HTMLIFrameElement;
    expect(frame.style.visibility).toBe("hidden");
    const box = screen.container.querySelector(".group\\/html-render") as HTMLElement;
    expect(box.getBoundingClientRect().height).toBeLessThan(160);
  });

  it("shows a stored comparison page at the preview height and when expanded", async () => {
    const stored = `<!doctype html><meta charset="utf-8"><head></head><body>
      <h1>方案 A</h1><h1>方案 B</h1>
    </body>`;
    const src = URL.createObjectURL(new Blob([stored], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const container = document.createElement("div");
    container.style.width = "728px";
    await using screen = await render(
      <HtmlRenderFrame
        htmlRender={{ attachmentId: "card-html", title: "方案对比", height: 480 }}
        src={src}
      />,
      { container },
    );

    const preview = screen.getByTitle("方案对比");
    await page.frameLocator(preview).getByRole("heading", { name: "方案 A" }).click();
    await page.frameLocator(preview).getByRole("heading", { name: "方案 B" }).click();
    expect(screen.container.querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
    const box = screen.container.querySelector(".group\\/html-render") as HTMLElement;
    expect(box.style.height).toBe("480px");
    expect(box.getBoundingClientRect().height).toBeGreaterThan(200);
    const frame = preview.element() as HTMLIFrameElement;
    expect(frame.style.visibility).not.toBe("hidden");
    expect(frame.getBoundingClientRect().height).toBeGreaterThan(200);

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    const expanded = dialog.getByTitle("方案对比");
    await page.frameLocator(expanded).getByRole("heading", { name: "方案 A" }).click();
    await page.frameLocator(expanded).getByRole("heading", { name: "方案 B" }).click();
    expect(dialog.element().querySelector('[data-slot="html-render-unavailable"]')).toBeNull();
    const expandedFrame = expanded.element() as HTMLIFrameElement;
    expect(expandedFrame.getBoundingClientRect().height).toBeGreaterThan(200);
  });
});
