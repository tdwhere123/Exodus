// @effect-diagnostics nodeBuiltinImport:off - Node-only loopback and process-pipe adapter.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

const DEFAULT_CALLBACK_PATH = "/callback";
const VALID_CALLBACK_PATH = /^\/[A-Za-z0-9/_-]*$/;
const MAX_CALLBACK_PATH_LENGTH = 128;
const MAX_PROVIDER_LABEL_LENGTH = 64;
const MAX_OAUTH_PARAM_LENGTH = 2048;

export function normalizeCallbackPath(path: string = DEFAULT_CALLBACK_PATH): string | undefined {
  if (
    path.length === 0 ||
    path.length > MAX_CALLBACK_PATH_LENGTH ||
    !VALID_CALLBACK_PATH.test(path) ||
    path.includes("..") ||
    path.includes("//")
  ) {
    return undefined;
  }
  return path;
}

function sanitizeProviderLabel(provider?: string): string {
  if (!provider) return "OAuth";
  const cleaned = provider
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, MAX_PROVIDER_LABEL_LENGTH);
  return cleaned.length > 0 ? cleaned : "OAuth";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderCallbackHtml(title: string, body: string): string {
  const safeTitle = escapeHtml(title);
  const safeBody = escapeHtml(body);
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${safeTitle}</title>`,
    "</head>",
    "<body>",
    `<h1>${safeTitle}</h1>`,
    `<p>${safeBody}</p>`,
    "</body>",
    "</html>",
  ].join("");
}

export const callbackUri = (port: number, callbackPath: string = DEFAULT_CALLBACK_PATH) => {
  const normalized = normalizeCallbackPath(callbackPath);
  if (!normalized) throw new Error("Invalid OAuth callback path.");
  return `http://127.0.0.1:${port}${normalized}`;
};

export const stateDigest = (state: string) =>
  NodeCrypto.createHash("sha256").update(state).digest("hex");

export function respond(
  response: NodeHttp.ServerResponse,
  status: number,
  body: string,
  title?: string,
) {
  if (response.destroyed || response.writableEnded) return;
  const heading =
    title ?? (status === 200 ? "Authorization Completed" : "Authorization Not Completed");
  response
    .writeHead(status, {
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      Connection: "close",
    })
    .end(renderCallbackHtml(heading, body));
}

export type LoopbackOAuthDelivery = {
  readonly state: string;
  readonly code: string | null;
  readonly iss?: string;
  readonly response: NodeHttp.ServerResponse;
};

/** Both native and WSL use this IPv4-only, single-use loopback callback listener. */
export function openOAuthLoopback(options: {
  readonly provider?: string;
  readonly callbackPath?: string;
  readonly timeoutMs?: number;
  readonly validState: (state: string) => boolean;
  readonly receive: (delivery: LoopbackOAuthDelivery) => void;
  readonly ready: (port: number) => void;
  readonly failed: () => void;
  readonly closed?: () => void;
}) {
  const callbackPath = normalizeCallbackPath(options.callbackPath);
  if (!callbackPath) {
    options.failed();
    return () => {};
  }
  const label = sanitizeProviderLabel(options.provider);
  const queryPrefix = `${callbackPath}?`;
  let accepted: NodeHttp.ServerResponse | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const close = (status = 409) => {
    if (closed) return;
    closed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (accepted)
      respond(
        accepted,
        status,
        status === 200
          ? `${label} authorization completed. You can return to Exodus.`
          : `${label} authorization was not completed. Return to Exodus to try again.`,
      );
    server.close();
    server.closeIdleConnections();
    options.closed?.();
  };

  const server = NodeHttp.createServer((request, response) => {
    const address = server.address();
    if (
      closed ||
      !address ||
      typeof address === "string" ||
      request.headersDistinct.host?.length !== 1 ||
      request.headers.host !== `127.0.0.1:${address.port}` ||
      request.method !== "GET" ||
      !request.url?.startsWith(queryPrefix)
    ) {
      return respond(response, 404, `Unknown ${label} authorization callback.`);
    }
    const params = new URLSearchParams(request.url.slice(queryPrefix.length));
    const code = params.get("code");
    const state = params.get("state");
    const iss = params.get("iss");
    if (
      params.getAll("state").length !== 1 ||
      !state ||
      !options.validState(state) ||
      params.getAll("code").length > 1 ||
      params.getAll("error").length > 1 ||
      params.getAll("iss").length > 1 ||
      (iss !== null && (iss.length === 0 || iss.length > MAX_OAUTH_PARAM_LENGTH)) ||
      (params.has("error")
        ? code !== null || !params.get("error")
        : !code || code.length > MAX_OAUTH_PARAM_LENGTH)
    ) {
      return respond(response, 400, `Invalid ${label} authorization callback.`);
    }
    if (accepted)
      return respond(response, 409, `This ${label} authorization callback was already used.`);
    accepted = response;
    options.receive({
      state,
      code,
      ...(iss !== null ? { iss } : {}),
      response,
    });
  });

  server.setTimeout(15_000, (socket) => socket.destroy());
  server.on("error", () => {
    close();
    options.failed();
  });
  server.listen(0, "127.0.0.1", () => {
    if (closed) return void server.close();
    const address = server.address();
    if (address && typeof address !== "string") {
      if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
        // @effect-diagnostics-next-line globalTimers:off - Native loopback server deadline outside Effect.
        timer = setTimeout(() => close(408), options.timeoutMs);
        timer.unref?.();
      }
      options.ready(address.port);
    } else {
      close();
      options.failed();
    }
  });
  return close;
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
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(line);
  if (expectedBytes.length !== actualBytes.length) return;
  if (!NodeCrypto.timingSafeEqual(expectedBytes, actualBytes)) return;
  return { id, data };
}

function decodeBase64UrlExact(encoded: string): string | undefined {
  const bytes = Buffer.from(encoded, "base64url");
  if (bytes.toString("base64url") !== encoded) return undefined;
  return bytes.toString("utf8");
}

export function encodeOpenFrame(callbackPath?: string, provider?: string): string {
  const normalized = normalizeCallbackPath(callbackPath);
  if (!normalized) throw new Error("Invalid OAuth callback path.");
  const label = sanitizeProviderLabel(provider ?? "Google");
  if (normalized === DEFAULT_CALLBACK_PATH && label === "Google") return "open";
  return `open:${Buffer.from(normalized).toString("base64url")}:${Buffer.from(label).toString("base64url")}`;
}

export function parseOpenFrame(
  data: string,
): { readonly callbackPath: string; readonly provider: string } | undefined {
  if (data === "open") return { callbackPath: DEFAULT_CALLBACK_PATH, provider: "Google" };
  if (!data.startsWith("open:")) return undefined;
  const parts = data.split(":");
  if (parts.length !== 3) return undefined;
  const rawPath = decodeBase64UrlExact(parts[1]!);
  const rawProvider = decodeBase64UrlExact(parts[2]!);
  if (rawPath === undefined || rawProvider === undefined) return undefined;
  const callbackPath = normalizeCallbackPath(rawPath);
  if (!callbackPath) return undefined;
  return { callbackPath, provider: sanitizeProviderLabel(rawProvider) };
}

export function encodeCallbackFrame(
  port: number,
  state: string,
  code: string | null,
  iss?: string,
): string {
  const base = `callback:${port}:${Buffer.from(state).toString("base64url")}:${Buffer.from(code ?? "").toString("base64url")}`;
  return iss === undefined ? base : `${base}:${Buffer.from(iss).toString("base64url")}`;
}

export function parseCallbackFrame(
  data: string,
  expectedPort: number,
  expectedState: string,
): { readonly code: string | null; readonly iss?: string } | undefined {
  const prefix = `callback:${expectedPort}:${Buffer.from(expectedState).toString("base64url")}:`;
  if (!data.startsWith(prefix)) return undefined;
  const rest = data.slice(prefix.length);
  const parts = rest.split(":");
  if (parts.length !== 1 && parts.length !== 2) return undefined;
  const encodedCode = parts[0]!;
  const decodedCode = decodeBase64UrlExact(encodedCode);
  if (decodedCode === undefined || decodedCode.length > MAX_OAUTH_PARAM_LENGTH) return undefined;
  if (parts.length === 1) {
    return { code: encodedCode ? decodedCode : null };
  }
  const encodedIss = parts[1]!;
  const decodedIss = decodeBase64UrlExact(encodedIss);
  if (
    decodedIss === undefined ||
    decodedIss.length === 0 ||
    decodedIss.length > MAX_OAUTH_PARAM_LENGTH
  ) {
    return undefined;
  }
  return { code: encodedCode ? decodedCode : null, iss: decodedIss };
}
