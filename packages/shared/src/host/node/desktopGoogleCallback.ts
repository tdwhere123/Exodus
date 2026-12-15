// @effect-diagnostics nodeBuiltinImport:off - Node-only loopback and process-pipe adapter.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

export const callbackUri = (port: number) => `http://127.0.0.1:${port}/callback`;
export const stateDigest = (state: string) =>
  NodeCrypto.createHash("sha256").update(state).digest("hex");

export function respond(response: NodeHttp.ServerResponse, status: number, body: string) {
  if (response.destroyed || response.writableEnded) return;
  response
    .writeHead(status, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      Connection: "close",
    })
    .end(body);
}

/** Both native and WSL use exactly this IPv4-only, single-use redirect. */
export function openGoogleLoopback(options: {
  readonly validState: (state: string) => boolean;
  readonly receive: (state: string, code: string | null, response: NodeHttp.ServerResponse) => void;
  readonly ready: (port: number) => void;
  readonly failed: () => void;
}) {
  let accepted: NodeHttp.ServerResponse | undefined;
  let closed = false;
  const server = NodeHttp.createServer((request, response) => {
    const address = server.address();
    if (
      closed ||
      !address ||
      typeof address === "string" ||
      request.headersDistinct.host?.length !== 1 ||
      request.headers.host !== `127.0.0.1:${address.port}` ||
      request.method !== "GET" ||
      !request.url?.startsWith("/callback?")
    ) {
      return respond(response, 404, "Unknown Google sign-in callback.");
    }
    const params = new URLSearchParams(request.url.slice("/callback?".length));
    const code = params.get("code");
    const state = params.get("state");
    if (
      params.getAll("state").length !== 1 ||
      !state ||
      !options.validState(state) ||
      params.getAll("code").length > 1 ||
      params.getAll("error").length > 1 ||
      (params.has("error") ? code !== null || !params.get("error") : !code || code.length > 2048)
    ) {
      return respond(response, 400, "Invalid Google sign-in callback.");
    }
    if (accepted) return respond(response, 409, "This Google sign-in callback was already used.");
    accepted = response;
    options.receive(state, code, response);
  });
  server.setTimeout(15_000, (socket) => socket.destroy());
  server.on("error", options.failed);
  server.listen(0, "127.0.0.1", () => {
    if (closed) return void server.close();
    const address = server.address();
    if (address && typeof address !== "string") options.ready(address.port);
    else options.failed();
  });
  return (status = 409) => {
    if (closed) return;
    closed = true;
    if (accepted)
      respond(
        accepted,
        status,
        status === 200
          ? "Google authorization completed. You can return to Exodus."
          : "Google authorization was not completed. Return to Exodus to try again.",
      );
    server.close();
    server.closeIdleConnections();
  };
}

// The WSL stdout pipe is shared with logs. Only this launch's authenticated
// controls may open a port. Codes and state travel in the private stdin direction.
export const CONTROL_MARKER = 0x1e;
export function signFrame(key: string, direction: "host" | "desktop", id: number, data: string) {
  const payload = `${id}:${data}`;
  const tag = NodeCrypto.createHmac("sha256", key).update(`${direction}:${payload}`).digest("hex");
  return `${tag}:${payload}`;
}

export function verifyFrame(key: string, direction: "host" | "desktop", line: string) {
  const match = /^([a-f0-9]{64}):([1-9]\d{0,14}):([A-Za-z0-9_:.-]+)$/.exec(line);
  if (!match) return;
  const id = Number(match[2]);
  const data = match[3]!;
  const expected = signFrame(key, direction, id, data);
  if (!NodeCrypto.timingSafeEqual(Buffer.from(expected), Buffer.from(line))) return;
  return { id, data };
}
