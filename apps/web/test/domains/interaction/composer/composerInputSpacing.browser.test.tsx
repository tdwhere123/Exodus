import { expect, it } from "vite-plus/test";

import "~/index.css";
import "~/ui/crate.css";
import "~/shell/workspaceAppearance.css";
import "~/mobile/mobileChrome.css";
import "~/mobile/mobileR10.css";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { serializeBotMention } from "~/domains/interaction/controls/botMention";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { MobileDynamicComposer } from "~/mobile/components/MobileComposerChrome";
import { Textarea } from "~/ui/primitives/textarea";
import { render } from "../../../render";
import { BOT_ALPHA, FORK_TARGET, MAIN_TARGET, REQ_1, ROOM_TARGET } from "./composer.test-fixtures";

it.each([MAIN_TARGET, FORK_TARGET, ROOM_TARGET])(
  "aligns the $kind first line and its mention backdrop below visible content",
  async (target) => {
    const store = createInteractionTargetStore({ storage: null });
    store.setDraftText(
      target.conversationId,
      serializeBotMention({ botId: BOT_ALPHA, label: "研究员" }) + " 看看这份文件",
    );
    await using screen = await render(
      <div data-exodus-shell="" data-ex-desktop="">
        <ExodusComposer target={target} store={store} />
      </div>,
      { router: false },
    );
    const input = screen.container.querySelector("textarea")!;
    const backdrop = screen.container.querySelector('[data-slot="composer-mention-backdrop"]')!;
    const text = getComputedStyle(input);
    const overlay = getComputedStyle(backdrop);
    expect(text.paddingTop).toBe(target.kind === "main" ? "18px" : "14px");
    expect(overlay.padding).toBe(text.padding);
    expect(overlay.lineHeight).toBe(text.lineHeight);
    expect(backdrop.getBoundingClientRect().top).toBe(input.getBoundingClientRect().top);
  },
);

it("centers the mobile placeholder and keeps a short draft compact while real lines grow", async () => {
  await using screen = await render(
    <div data-mobile-slot="root" data-exodus-shell="" style={{ width: 390 }}>
      {["", "第一行", "第一行\n第二行"].map((value) => (
        <MobileDynamicComposer
          key={value}
          value={value}
          placeholder="发送消息…"
          onChange={() => {}}
          onSend={() => {}}
        />
      ))}
    </div>,
    { router: false },
  );
  const [idle, single, multi] = screen.container.querySelectorAll("textarea");
  const style = getComputedStyle(idle!);
  const lineCenter = parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
  expect(Math.abs(lineCenter - idle!.clientHeight / 2)).toBeLessThan(1);
  const singleStyle = getComputedStyle(single!);
  const singleCenter = parseFloat(singleStyle.paddingTop) + parseFloat(singleStyle.lineHeight) / 2;
  expect(Math.abs(singleCenter - single!.clientHeight / 2)).toBeLessThan(1);
  expect(single!.clientHeight).toBe(idle!.clientHeight);
  expect(single!.clientHeight).toBe(44);
  expect(getComputedStyle(multi!).paddingTop).toBe(singleStyle.paddingTop);
  expect(multi!.clientHeight - single!.clientHeight).toBeGreaterThanOrEqual(
    Math.floor(parseFloat(singleStyle.lineHeight)),
  );
});

it.each([
  ["sm", 8, 2],
  ["default", 10, undefined],
  ["lg", 12, 4],
] as const)(
  "reserves space for all rows and both insets in %s textareas",
  async (size, inset, rows) => {
    await using screen = await render(<Textarea size={size} rows={rows} />, { router: false });
    const field = screen.container.querySelector("textarea")!;
    const style = getComputedStyle(field);
    expect(style.paddingTop).toBe(`${inset}px`);
    expect(style.paddingBottom).toBe(style.paddingTop);
    const height = (rows ?? 3) * parseFloat(style.lineHeight) + 2 * inset;
    expect(Math.abs(field.clientHeight - height)).toBeLessThan(1);
  },
);

it("keeps sending and thinking above the editor without moving the draft or its attachments", async () => {
  const store = createInteractionTargetStore({ storage: null });
  const conversation = MAIN_TARGET.conversationId;
  store.setDraftText(conversation, "补充一句");
  store.addDraftAttachment(conversation, {
    id: "document",
    name: "设计说明.pdf",
    mimeType: "application/pdf",
    sizeBytes: 256,
  });
  store.setDraftAttachmentUpload(conversation, "document", {
    status: "uploading",
    file: new File([], "设计说明.pdf"),
  });
  const editor = (phase: "sending" | "thinking" | "idle") => (
    <div data-exodus-shell="" data-ex-desktop="">
      <ExodusComposer
        target={MAIN_TARGET}
        store={store}
        initialSendState={phase === "sending" ? { phase, requestId: REQ_1 } : undefined}
        topSlot={phase === "thinking" ? <ComposerSurface.Activity /> : null}
      />
    </div>
  );
  await using screen = await render(editor("sending"), { router: false });
  const surface = screen.container.querySelector('[data-slot="composer-surface"]')!;
  const input = surface.querySelector("textarea")!;
  const height = surface.clientHeight;
  const status = () =>
    screen.container.querySelector(
      '[data-slot="composer-send-status"],[data-slot="composer-activity"]',
    );
  for (const phase of ["sending", "thinking", "idle"] as const) {
    await screen.rerender(editor(phase));
    if (phase === "idle") expect(status()).toBeNull();
    else {
      expect(status()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        surface.getBoundingClientRect().top,
      );
      expect(Boolean(status()!.querySelector('[data-slot="spinner"]'))).toBe(phase === "sending");
      expect(Boolean(status()!.querySelector('[data-slot="thinking-dots"]'))).toBe(
        phase === "thinking",
      );
    }
    expect(surface.clientHeight).toBe(height);
    expect(surface.querySelector("textarea")).toBe(input);
    expect(input.value).toBe("补充一句");
    expect(surface.querySelector('[data-slot="composer-attachment-chip"]')?.textContent).toContain(
      "设计说明.pdf",
    );
  }
});
