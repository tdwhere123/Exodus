import * as NodeAssert from "node:assert/strict";

// Interrupt only the browser's receipt of this send. The real Host must still
// commit it. Reload removes the interceptor before the user retries.
export function interruptReceipt(prompt) {
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (typeof data === "string" && data.includes(prompt)) {
      const packets = [JSON.parse(data)].flat();
      const request = packets.find(
        (packet) =>
          packet.tag === "exodus.command.dispatch" &&
          packet.payload?.command === "main.send" &&
          packet.payload.payload?.text === prompt,
      );
      if (request) {
        WebSocket.prototype.send = send;
        this.addEventListener(
          "message",
          (event) => {
            if (typeof event.data !== "string" || !event.data.includes('"Exit"')) return;
            const frames = [JSON.parse(event.data)].flat();
            // A mixed frame would suppress unrelated RPCs and invalidate the probe.
            if (frames.length !== 1) return;
            if (
              frames.some((p) => p._tag === "Exit" && String(p.requestId) === String(request.id))
            ) {
              event.stopImmediatePropagation();
              globalThis[Symbol.for("exodus-test:lost-receipt")] = true;
            }
          },
          { capture: true },
        );
      }
    }
    return send.call(this, data);
  };
}

export async function retryAfterReload({ page, selectJourneyBot, requests, waitForProjection }) {
  await page.waitForFunction(() => globalThis[Symbol.for("exodus-test:lost-receipt")]);
  NodeAssert.equal(requests.length, 1);
  NodeAssert.ok(requests[0].requestId);
  await page.reload({ waitUntil: "domcontentloaded" });
  await selectJourneyBot(page);
  const retry = page.getByRole("button", { name: "Retry with same request ID", exact: true });
  await retry.waitFor();
  NodeAssert.equal(requests.length, 1);
  await retry.click();
  await waitForProjection(() => requests.length >= 2);
  NodeAssert.deepEqual(requests, [requests[0], requests[0]]);
  await retry.waitFor({ state: "hidden" });
}
