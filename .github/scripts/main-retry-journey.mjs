import * as NodeAssert from "node:assert/strict";

// Install before the RPC runtime subscribes. Only the first page arms the probe.
export function interruptReceipt(origin) {
  if (typeof window !== "undefined" && (window !== window.top || location.origin !== origin))
    return;
  const target = new URL("/ws", origin);
  target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
  const armed = Symbol.for("exodus-test:interrupt-prompt");
  globalThis.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      const url = new URL(this.url);
      if (url.origin !== target.origin || url.pathname !== target.pathname) return;
      let pending;
      const send = this.send;
      this.send = function (data) {
        const prompt = globalThis[armed];
        if (prompt && typeof data === "string" && data.includes(prompt)) {
          const request = [JSON.parse(data)]
            .flat()
            .find(
              (packet) =>
                packet.tag === "exodus.command.dispatch" &&
                packet.payload?.command === "main.send" &&
                packet.payload.payload?.text === prompt,
            );
          if (request) {
            delete globalThis[armed];
            pending = String(request.id);
          }
        }
        return send.call(this, data);
      };
      this.addEventListener("message", (event) => {
        if (
          pending === undefined ||
          typeof event.data !== "string" ||
          !event.data.includes('"Exit"')
        )
          return;
        const frames = [JSON.parse(event.data)].flat();
        // A mixed frame would suppress unrelated RPCs and invalidate the probe.
        if (
          frames.length !== 1 ||
          frames[0]._tag !== "Exit" ||
          String(frames[0].requestId) !== pending
        )
          return;
        pending = undefined;
        event.stopImmediatePropagation();
        globalThis[Symbol.for("exodus-test:lost-receipt")] = true;
      });
    }
  };
}

export async function retryAfterReload({
  page,
  selectJourneyBot,
  requests,
  waitForProjection,
  markStage,
}) {
  await page.waitForFunction(() => globalThis[Symbol.for("exodus-test:lost-receipt")]);
  NodeAssert.equal(requests.length, 1);
  NodeAssert.ok(requests[0].requestId);
  const hasFrozenSend = () =>
    page.evaluate(() =>
      Object.keys(localStorage).some((key) => key.includes("exodus:interaction-send:v1:")),
    );
  markStage("main-retry-persist-before-reload");
  NodeAssert.ok(await hasFrozenSend());
  markStage("main-retry-reload");
  await page.reload({ waitUntil: "domcontentloaded" });
  await selectJourneyBot(page);
  markStage("main-retry-persist-after-reload");
  NodeAssert.ok(await hasFrozenSend());
  markStage("main-retry-recovery-control");
  const retry = page.getByRole("button", { name: "Check and retry original message", exact: true });
  await retry.waitFor();
  NodeAssert.equal(requests.length, 1);
  await retry.click();
  markStage("main-retry-replay");
  await waitForProjection(() => requests.length >= 2);
  NodeAssert.deepEqual(requests, [requests[0], requests[0]]);
  await retry.waitFor({ state: "hidden" });
}
