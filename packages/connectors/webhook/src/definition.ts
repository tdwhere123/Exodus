// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical filter digest hashes config deterministically and synchronously.
import * as NodeCrypto from "node:crypto";
import {
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  isWebhookDedupeTemplate,
} from "@exodus/contracts/observation";
import { PositiveInt, TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
} from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const WEBHOOK_DEFAULT_COALESCE_WINDOW_SECONDS = 120;
export const WEBHOOK_MIN_COALESCE_WINDOW_SECONDS = 10;
export const WEBHOOK_MAX_COALESCE_WINDOW_SECONDS = 3600;

export const WebhookSignatureConfig = strictStruct({
  header: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  encoding: Schema.Literals(["hex", "base64"]),
  prefix: Schema.String.check(Schema.isMaxLength(128)),
});
export type WebhookSignatureConfig = typeof WebhookSignatureConfig.Type;

const WebhookFilterPath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^(body|headers|query)(\.|$)/),
);

const WebhookFilterListValue = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.isPattern(/^[^,\s](?:[^,]*[^,\s])?$/),
);

export const WebhookFilterRule = Schema.Union([
  strictStruct({
    path: WebhookFilterPath,
    op: Schema.Literals(["equals", "notEquals", "startsWith"]),
    value: Schema.String,
  }),
  strictStruct({
    path: WebhookFilterPath,
    op: Schema.Literal("in"),
    value: Schema.Array(WebhookFilterListValue).check(Schema.isMinLength(1)),
  }),
  strictStruct({
    path: WebhookFilterPath,
    op: Schema.Literal("exists"),
  }),
]);
export type WebhookFilterRule = typeof WebhookFilterRule.Type;

const WebhookDedupeTemplate = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.makeFilter(isWebhookDedupeTemplate, {
    expected: "a webhook dedupe template with valid placeholders",
  }),
);

export const WebhookDedupeConfig = strictStruct({
  replayKey: Schema.optionalKey(WebhookDedupeTemplate),
  coalesceKey: Schema.optionalKey(WebhookDedupeTemplate),
  coalesceWindowSeconds: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({
        minimum: WEBHOOK_MIN_COALESCE_WINDOW_SECONDS,
        maximum: WEBHOOK_MAX_COALESCE_WINDOW_SECONDS,
      }),
    ),
  ),
});
export type WebhookDedupeConfig = typeof WebhookDedupeConfig.Type;

export const WebhookSubscriptionConfig = strictStruct({
  hookId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  label: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  signature: Schema.optionalKey(Schema.NullOr(WebhookSignatureConfig)),
  maxDeliveryAgeMinutes: Schema.optionalKey(
    Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_WEBHOOK_DELIVERY_AGE_MINUTES })),
    ),
  ),
  dedupe: Schema.optionalKey(WebhookDedupeConfig),
  filters: Schema.optionalKey(
    Schema.Array(WebhookFilterRule).check(Schema.isMaxLength(MAX_WEBHOOK_FILTERS)),
  ),
});
export type WebhookSubscriptionConfig = typeof WebhookSubscriptionConfig.Type;

export const decodeWebhookSubscriptionConfigOption = Schema.decodeUnknownOption(
  WebhookSubscriptionConfig,
  { onExcessProperty: "error" },
);

export function normalizeWebhookFilterDigest(config: WebhookSubscriptionConfig): string {
  const canonical = {
    signature:
      config.signature == null
        ? null
        : {
            header: config.signature.header.toLowerCase(),
            encoding: config.signature.encoding,
            prefix: config.signature.prefix,
          },
    maxDeliveryAgeMinutes: config.maxDeliveryAgeMinutes ?? null,
    dedupe:
      config.dedupe === undefined
        ? null
        : {
            replayKey: config.dedupe.replayKey ?? null,
            coalesceKey: config.dedupe.coalesceKey ?? null,
            coalesceWindowSeconds:
              config.dedupe.coalesceWindowSeconds ?? WEBHOOK_DEFAULT_COALESCE_WINDOW_SECONDS,
          },
    filters: config.filters ?? [],
  };
  const digest = NodeCrypto.createHash("sha256")
    .update(JSON.stringify(canonical), "utf8")
    .digest("hex");
  return `webhook:v1:${digest}`;
}

export const webhookSourceDefinition = defineEnvironmentSource<WebhookSubscriptionConfig>({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: WebhookSubscriptionConfig,
  supportedCoverageModes: ["push_stream"],
  normalizeTarget: (config) => `webhook:${config.hookId}`,
  normalizeFilter: normalizeWebhookFilterDigest,
  describeSource: (config) => config.label ?? `Webhook ${config.hookId}`,
});
