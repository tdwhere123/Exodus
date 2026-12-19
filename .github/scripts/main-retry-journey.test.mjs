import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { interruptReceipt } from "./main-retry-journey.mjs";

NodeTest.test("only the targeted send loses its receipt and the retry reaches the browser", (t) => {
  const sent = [];
  class Socket extends EventTarget {
    url = "ws://localhost/ws";
    send(data) {
      sent.push(JSON.parse(data));
    }
  }
  const original = globalThis.WebSocket;
  const key = Symbol.for("exodus-test:lost-receipt");
  t.after(() => {
    globalThis.WebSocket = original;
    delete globalThis[key];
  });
  globalThis.WebSocket = Socket;
  interruptReceipt("http://localhost");
  const socket = new WebSocket();
  const received = [];
  globalThis[Symbol.for("exodus-test:interrupt-prompt")] = "hello";
  for (const [id, text] of [
    [1, "other"],
    [2, "hello"],
    [3, "hello"],
  ]) {
    socket.send(
      JSON.stringify({
        id,
        tag: "exodus.command.dispatch",
        payload: { command: "main.send", payload: { text } },
      }),
    );
  }
  socket.addEventListener("message", (event) =>
    received.push(...[JSON.parse(event.data)].flat().map((packet) => packet.requestId)),
  );
  const mixed = [
    { _tag: "Exit", requestId: 2 },
    { _tag: "Exit", requestId: 4 },
  ];
  socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(mixed) }));
  NodeAssert.equal(globalThis[key], undefined);
  NodeAssert.deepEqual(received.splice(0), [2, 4]);
  for (const requestId of [1, 2, 3]) {
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ _tag: "Exit", requestId }),
      }),
    );
  }
  NodeAssert.equal(globalThis[key], true);
  NodeAssert.deepEqual(
    sent.map(({ id }) => id),
    [1, 2, 3],
  );
  NodeAssert.deepEqual(received, [1, 3]);
});
