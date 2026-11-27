// @effect-diagnostics-next-line nodeBuiltinImport:off -- Dedupe digests must be deterministic SHA-256 hashes computed synchronously.
import * as NodeCrypto from "node:crypto";

import { WEBHOOK_DEFAULT_COALESCE_WINDOW_SECONDS, type WebhookDedupeConfig } from "./definition.ts";
import { renderUntrustedWebhookTemplate, type WebhookDeliveryRequest } from "./redaction.ts";

export interface WebhookResolvedDedupe {
  readonly dedupeKey: string;
  readonly replayDigest: string | null;
  readonly coalesceKey: string | null;
  readonly coalesceWindowMs: number;
}

export function computeWebhookDedupeKey(
  template: string | undefined,
  request: WebhookDeliveryRequest,
): string | null {
  if (template === undefined) return null;
  const rendered = renderUntrustedWebhookTemplate(template, request, "", true);
  if (rendered.missing.length > 0 || rendered.text === "") return null;
  return NodeCrypto.createHash("sha256").update(rendered.text, "utf8").digest("hex");
}

export function resolveWebhookDedupeKeys(input: {
  readonly dedupe?: WebhookDedupeConfig | undefined;
  readonly request: WebhookDeliveryRequest;
  readonly fallbackDeliveryId: string;
}): WebhookResolvedDedupe {
  const replayDigest = computeWebhookDedupeKey(input.dedupe?.replayKey, input.request);
  const coalesceKey = computeWebhookDedupeKey(input.dedupe?.coalesceKey, input.request);
  const coalesceWindowSeconds =
    input.dedupe?.coalesceWindowSeconds ?? WEBHOOK_DEFAULT_COALESCE_WINDOW_SECONDS;
  return {
    dedupeKey: replayDigest === null ? input.fallbackDeliveryId : `replay:${replayDigest}`,
    replayDigest,
    coalesceKey,
    coalesceWindowMs: coalesceKey === null ? 0 : coalesceWindowSeconds * 1000,
  };
}
