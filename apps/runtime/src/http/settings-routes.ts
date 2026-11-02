import type { IncomingMessage, ServerResponse } from "node:http";
import { ErrorCode } from "@exodus/contracts";
import { testProviderConnection, type ConnectTransport } from "../creds/connect-test.js";
import {
  deleteProvider,
  getProvider,
  listProviders,
  toPublicProvider,
  upsertProvider,
  type UpsertProviderInput,
} from "../creds/provider-store.js";
import {
  deleteProviderSecret,
  getProviderSecret,
  putProviderSecret,
  redactSecrets,
} from "../creds/vault.js";
import { formatModelPrice } from "../pricing/format-model-price.js";
import { rotateLocalAuth } from "../local-auth/token.js";

export type SettingsPaths = {
  providersConfig: string;
  credentialsVault: string;
  localAuthToken: string;
};

export type SettingsContext = {
  paths: SettingsPaths;
  /** Secrets seen this process — used only for log redaction, never returned. */
  knownSecrets: string[];
  log: (line: string) => void;
  transport?: ConnectTransport;
  writable: boolean;
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, limit = 64_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function rememberSecret(ctx: SettingsContext, apiKey: string): void {
  if (apiKey && !ctx.knownSecrets.includes(apiKey)) ctx.knownSecrets.push(apiKey);
}

function publicModelsWithPrices(providerId: string, ctx: SettingsContext) {
  const got = getProvider(ctx.paths.providersConfig, providerId);
  if (!got.ok) return got;
  const models = got.value.models.map((m) => ({
    id: m.id,
    displayName: m.displayName ?? m.id,
    inputPrice: formatModelPrice(m.inputPricePerMTok ?? null),
    outputPrice: formatModelPrice(m.outputPricePerMTok ?? null),
  }));
  return { ok: true as const, value: models };
}

/**
 * Handle /v1/settings/* and /v1/integrations/:id secret write paths.
 * Secrets are write-only over HTTP — never returned in responses.
 */
export async function handleSettingsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: SettingsContext,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const { pathname } = url;
  const method = req.method ?? "GET";

  if (pathname === "/v1/settings/providers" && method === "GET") {
    const listed = listProviders(ctx.paths.providersConfig);
    if (!listed.ok) {
      json(res, 500, { error: listed.code, detail: listed.detail });
      return true;
    }
    json(res, 200, { providers: listed.value.map(toPublicProvider) });
    return true;
  }

  if (pathname === "/v1/settings/providers" && method === "PUT") {
    if (!ctx.writable) {
      json(res, 503, { error: ErrorCode.FORBIDDEN, detail: "runtime not writable" });
      return true;
    }
    let body: UpsertProviderInput & { apiKey?: string };
    try {
      body = JSON.parse(await readBody(req)) as UpsertProviderInput & { apiKey?: string };
    } catch {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "invalid JSON body" });
      return true;
    }
    const apiKey = typeof body.apiKey === "string" ? body.apiKey : undefined;
    if (apiKey) rememberSecret(ctx, apiKey);
    const saved = upsertProvider(ctx.paths.providersConfig, body);
    if (!saved.ok) {
      ctx.log(redactSecrets(`provider upsert failed: ${saved.detail}`, ctx.knownSecrets));
      json(res, saved.code === ErrorCode.VALIDATION ? 400 : 500, {
        error: saved.code,
        detail: redactSecrets(saved.detail, ctx.knownSecrets),
      });
      return true;
    }
    if (apiKey) {
      const vaulted = putProviderSecret(ctx.paths.credentialsVault, saved.value.id, { apiKey });
      if (!vaulted.ok) {
        ctx.log(redactSecrets(`vault write failed: ${vaulted.detail}`, ctx.knownSecrets));
        json(res, 500, { error: vaulted.code, detail: "failed to store credentials" });
        return true;
      }
    }
    ctx.log(`provider upserted id=${saved.value.id} kind=${saved.value.kind}`);
    json(res, 200, { provider: toPublicProvider(saved.value), secretStored: Boolean(apiKey) });
    return true;
  }

  const providerMatch = /^\/v1\/settings\/providers\/([^/]+)$/.exec(pathname);
  if (providerMatch && method === "GET") {
    const id = decodeURIComponent(providerMatch[1]!);
    const got = getProvider(ctx.paths.providersConfig, id);
    if (!got.ok) {
      json(res, got.code === ErrorCode.NOT_FOUND ? 404 : 500, { error: got.code, detail: got.detail });
      return true;
    }
    const prices = publicModelsWithPrices(id, ctx);
    json(res, 200, {
      provider: toPublicProvider(got.value),
      modelPrices: prices.ok ? prices.value : [],
      hasSecret: (() => {
        const s = getProviderSecret(ctx.paths.credentialsVault, id);
        return s.ok && s.value !== null;
      })(),
    });
    return true;
  }

  if (providerMatch && method === "DELETE") {
    if (!ctx.writable) {
      json(res, 503, { error: ErrorCode.FORBIDDEN, detail: "runtime not writable" });
      return true;
    }
    const id = decodeURIComponent(providerMatch[1]!);
    const deleted = deleteProvider(ctx.paths.providersConfig, id);
    if (!deleted.ok) {
      json(res, deleted.code === ErrorCode.NOT_FOUND ? 404 : 500, {
        error: deleted.code,
        detail: deleted.detail,
      });
      return true;
    }
    void deleteProviderSecret(ctx.paths.credentialsVault, id);
    ctx.log(`provider deleted id=${id}`);
    json(res, 200, { ok: true });
    return true;
  }

  const connectMatch = /^\/v1\/settings\/providers\/([^/]+)\/connect-test$/.exec(pathname);
  if (connectMatch && method === "POST") {
    const id = decodeURIComponent(connectMatch[1]!);
    const got = getProvider(ctx.paths.providersConfig, id);
    if (!got.ok) {
      json(res, got.code === ErrorCode.NOT_FOUND ? 404 : 500, { error: got.code, detail: got.detail });
      return true;
    }
    const secret = getProviderSecret(ctx.paths.credentialsVault, id);
    if (!secret.ok || !secret.value) {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "no credentials stored for provider" });
      return true;
    }
    rememberSecret(ctx, secret.value.apiKey);
    const result = await testProviderConnection({
      provider: got.value,
      apiKey: secret.value.apiKey,
      ...(ctx.transport ? { transport: ctx.transport } : {}),
    });
    if (!result.ok) {
      ctx.log(
        redactSecrets(`connect-test failed provider=${id} code=${result.code}`, ctx.knownSecrets),
      );
      json(res, result.code === ErrorCode.UNAUTHORIZED ? 401 : 502, {
        error: result.code,
        detail: redactSecrets(result.detail, ctx.knownSecrets),
      });
      return true;
    }
    ctx.log(`connect-test ok provider=${id} status=${result.status}`);
    json(res, 200, { ok: true, status: result.status, latencyMs: result.latencyMs });
    return true;
  }

  // Design §19: /v1/integrations/:id — secrets write-only (never read back).
  const integMatch = /^\/v1\/integrations\/([^/]+)$/.exec(pathname);
  if (integMatch && method === "PUT") {
    if (!ctx.writable) {
      json(res, 503, { error: ErrorCode.FORBIDDEN, detail: "runtime not writable" });
      return true;
    }
    const id = decodeURIComponent(integMatch[1]!);
    let body: { apiKey?: string };
    try {
      body = JSON.parse(await readBody(req)) as { apiKey?: string };
    } catch {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "invalid JSON body" });
      return true;
    }
    if (typeof body.apiKey !== "string" || !body.apiKey) {
      json(res, 400, { error: ErrorCode.VALIDATION, detail: "apiKey required" });
      return true;
    }
    rememberSecret(ctx, body.apiKey);
    const vaulted = putProviderSecret(ctx.paths.credentialsVault, id, { apiKey: body.apiKey });
    if (!vaulted.ok) {
      json(res, 500, { error: vaulted.code, detail: "failed to store credentials" });
      return true;
    }
    ctx.log(`integration secret stored id=${id}`);
    // Write-only: acknowledge without echoing the key.
    json(res, 200, { ok: true, id, secretStored: true });
    return true;
  }

  if (integMatch && method === "GET") {
    const id = decodeURIComponent(integMatch[1]!);
    const secret = getProviderSecret(ctx.paths.credentialsVault, id);
    // Never return the secret value — only presence.
    json(res, 200, {
      id,
      hasSecret: secret.ok && secret.value !== null,
    });
    return true;
  }

  if (pathname === "/v1/settings/local-auth/rotate" && method === "POST") {
    if (!ctx.writable) {
      json(res, 503, { error: ErrorCode.FORBIDDEN, detail: "runtime not writable" });
      return true;
    }
    const rotated = rotateLocalAuth(ctx.paths.localAuthToken);
    if (!rotated.ok) {
      json(res, 500, { error: rotated.code, detail: rotated.detail });
      return true;
    }
    ctx.log("local auth token rotated");
    // Token itself is not returned over HTTP — Desktop re-reads the channel file.
    json(res, 200, { ok: true, rotatedAt: rotated.value.rotatedAt });
    return true;
  }

  return false;
}
