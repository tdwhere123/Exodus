import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { MessageReadAloudButton } from "~/domains/interaction/voice/playback/MessageReadAloudButton";
import type { ReadAloudSource } from "~/domains/interaction/voice/playback/messageReadAloud";
import { render } from "../../../render";

it("does not play when a still-mounted conversation loses visibility while synthesis is pending", async () => {
  const promise = Promise.withResolvers<Awaited<ReturnType<ReadAloudSource["synthesize"]>>>();
  const synthesize = vi.fn<ReadAloudSource["synthesize"]>(() => promise.promise);
  const cancel = vi.fn(async () => undefined);
  const source = { synthesize, cancel };
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const view = (visible: boolean) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MessageReadAloudButton source={source} visible={visible} />
    </GTProvider>
  );

  try {
    await using screen = await render(view(true), { router: false });
    expect(synthesize).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Read aloud" }).click();
    await expect.element(page.getByRole("button", { name: "Stop reading" })).toBeVisible();

    await screen.rerender(view(false));
    const [requestId, signal] = synthesize.mock.calls[0]!;
    expect(signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(requestId);
    promise.resolve({ requestId, contentType: "audio/wav", audioBase64: "AAAA" });
    await screen.rerender(view(true));
    await expect.element(page.getByRole("button", { name: "Read aloud" })).toBeVisible();
    expect(play).not.toHaveBeenCalled();
  } finally {
    play.mockRestore();
  }
});
