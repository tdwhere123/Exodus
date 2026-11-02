import { ErrorCode } from "@exodus/contracts";
import type { ProviderConfig } from "./provider-store.js";
import { redactSecrets } from "./vault.js";

export type ConnectTransport = (input: {
  url: string;
  method: string;
  headers: Record<string, string>;
}) => Promise<{ status: number; bodyText: string }>;

export type ConnectTestInput = {
  provider: ProviderConfig;
  apiKey: string;
  /** Injected HTTP transport; defaults to global fetch. */
  transport?: ConnectTransport;
};

export type ConnectTestResult =
  | { ok: true; status: number; latencyMs: number }
  | {
      ok: false;
      code: typeof ErrorCode.MODEL_UNAVAILABLE | typeof ErrorCode.VALIDATION | typeof ErrorCode.UNAUTHORIZED;
      detail: string;
      status?: number;
    };

function defaultTransport(): ConnectTransport {
  return async ({ url, method, headers }) => {
    const res = await fetch(url, { method, headers });
    const bodyText = await res.text();
    return { status: res.status, bodyText };
  };
}

/**
 * Probe provider reachability without logging secrets.
 * Uses a lightweight GET/HEAD against baseUrl; callers should inject a fake transport in tests.
 */
export async function testProviderConnection(input: ConnectTestInput): Promise<ConnectTestResult> {
  if (!input.apiKey) {
    return { ok: false, code: ErrorCode.VALIDATION, detail: "apiKey required for connection test" };
  }
  let url: URL;
  try {
    url = new URL(input.provider.baseUrl);
  } catch {
    return { ok: false, code: ErrorCode.VALIDATION, detail: "invalid provider baseUrl" };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.apiKey}`,
    Accept: "application/json",
  };
  const transport = input.transport ?? defaultTransport();
  const started = Date.now();
  try {
    const res = await transport({ url: url.toString(), method: "GET", headers });
    const latencyMs = Date.now() - started;
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        code: ErrorCode.UNAUTHORIZED,
        detail: redactSecrets(`provider rejected credentials (HTTP ${res.status})`, [input.apiKey]),
        status: res.status,
      };
    }
    if (res.status >= 500) {
      return {
        ok: false,
        code: ErrorCode.MODEL_UNAVAILABLE,
        detail: redactSecrets(`provider unavailable (HTTP ${res.status})`, [input.apiKey]),
        status: res.status,
      };
    }
    // 2xx/4xx-other: endpoint reachable; auth may be endpoint-specific.
    if (res.status >= 200 && res.status < 500) {
      return { ok: true, status: res.status, latencyMs };
    }
    return {
      ok: false,
      code: ErrorCode.MODEL_UNAVAILABLE,
      detail: redactSecrets(`unexpected status ${res.status}`, [input.apiKey]),
      status: res.status,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: ErrorCode.MODEL_UNAVAILABLE,
      detail: redactSecrets(`connection failed: ${msg}`, [input.apiKey]),
    };
  }
}
