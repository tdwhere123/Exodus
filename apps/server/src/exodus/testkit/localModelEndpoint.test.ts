// @effect-diagnostics globalFetch:off - assert what a native fetch client sees when the HTTP stream breaks.
import { expect, it } from "vite-plus/test";

import { startLocalModelEndpoint } from "./localModelEndpoint.ts";

it("flushes scripted text before disconnecting and releases its listener on disposal", async () => {
  const url = await (async () => {
    await using endpoint = await startLocalModelEndpoint({
      chunks: [{ text: "Partial output" }],
      disconnect: true,
    });
    const url = `${endpoint.baseUrl}/chat/completions`;
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "local" }),
    });
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const stream = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    do {
      const frame = await stream.read();
      expect(frame.done).toBe(false);
      text += decoder.decode(frame.value, { stream: true });
    } while (!text.includes("Partial output"));
    await expect(stream.read()).rejects.toThrow();
    expect(await endpoint.requests[0]!.disconnected).toBe(true);
    return url;
  })();
  await expect(fetch(url)).rejects.toThrow();
});
