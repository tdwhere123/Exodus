import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { applyPalettePreferences } from "~/appearance/themeRuntime";
import { HtmlRenderFrame } from "~/domains/conversation/html-frame/HtmlRenderFrame";
import { act, render } from "../../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("updates the existing frame when palette and inherited body colors change", async () => {
  const style = document.createElement("style");
  style.textContent = `body * { --ex-canvas: inherit !important; --ex-text: inherit !important; }
    body[data-desk-palette="grove"] { --ex-canvas: rgb(10, 20, 30) !important; }
    body[data-desk-palette="ember"] { --ex-canvas: rgb(40, 50, 60) !important; }`;
  document.head.append(style);
  const storage = document.createElement("iframe");
  document.body.append(storage);
  const isolatedStorage = storage.contentWindow!.localStorage;
  const messages: unknown[] = [];
  const receive = (event: MessageEvent) => {
    if (event.data?.fixtureTheme) messages.push(event.data.fixtureTheme);
  };
  window.addEventListener("message", receive);
  try {
    const apply = (palette: "grove" | "ember") =>
      applyPalettePreferences(
        { mode: "dark", choices: { light: "grove", dark: palette }, custom: [] },
        { root: document.body, storage: isolatedStorage },
      );
    apply("grove");
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <div data-exodus-shell="">
          <HtmlRenderFrame
            view={{
              kind: "html_render",
              viewId: "v",
              htmlRender: { attachmentId: "a", title: "Test", height: 200 },
              src: `data:text/html,${encodeURIComponent('<script>window.addEventListener("message", e => parent.postMessage({fixtureTheme: e.data}, "*")); parent.postMessage({fixtureTheme: "ready"}, "*")</script>')}`,
              status: "ready",
            }}
          />
        </div>
      </GTProvider>,
      { router: false },
    );
    const frame = screen.container.querySelector("iframe")!;
    await vi.waitFor(() => expect(messages).toContain("ready"));
    await act(async () => {
      apply("ember");
    });
    await vi.waitFor(() =>
      expect(messages).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            styles: expect.objectContaining({
              variables: expect.objectContaining({ "--background": "rgb(40, 50, 60)" }),
            }),
          }),
        }),
      ),
    );
    await act(async () => {
      document.body.style.setProperty("--ex-text", "rgb(70, 80, 90)");
    });
    await vi.waitFor(() =>
      expect(messages).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            styles: expect.objectContaining({
              variables: expect.objectContaining({ "--foreground": "rgb(70, 80, 90)" }),
            }),
          }),
        }),
      ),
    );
    expect(screen.container.querySelector("iframe")).toBe(frame);
  } finally {
    window.removeEventListener("message", receive);
    style.remove();
    storage.remove();
    document.body.removeAttribute("data-desk-palette");
    document.body.removeAttribute("data-exodus-theme");
    document.body.style.removeProperty("--ex-text");
  }
});
