import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";

export const GMAIL_OBSERVATION_SOURCE_KIND = "external.mail";
export const GMAIL_CONNECTOR_KIND = "google-gmail";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const GMAIL_FILTER_PREFIX = "gmail:v2:";

const AccountId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
);
export const LabelId = TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,100}$/));
const Sender = TrimmedNonEmptyString.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[^\s<>@"\\;]+@[^\s<>@"\\;]+$/),
);
export const MailSubscriptionConfig = Schema.Struct({
  accountId: AccountId,
  label: Schema.optionalKey(LabelId),
  sender: Schema.optionalKey(Sender),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type MailSubscriptionConfig = typeof MailSubscriptionConfig.Type;

function normalizedFilter(config: MailSubscriptionConfig) {
  return {
    ...(config.label === undefined ? {} : { label: config.label }),
    ...(config.sender === undefined ? {} : { sender: config.sender.toLowerCase() }),
  };
}

export function normalizeMailFilter(config: MailSubscriptionConfig): string {
  return GMAIL_FILTER_PREFIX + JSON.stringify(normalizedFilter(config));
}

export function normalizeMailTarget(config: MailSubscriptionConfig): string {
  return `gmail:${config.accountId}`;
}

const decodeConfig = Schema.decodeUnknownOption(MailSubscriptionConfig);
export function gmailConfigFromRecord(record: {
  readonly targetKey: string;
  readonly filterDigest: string;
}): MailSubscriptionConfig | undefined {
  const target = /^gmail:([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/.exec(record.targetKey);
  if (
    !target ||
    record.filterDigest.length > 1024 ||
    !record.filterDigest.startsWith(GMAIL_FILTER_PREFIX)
  )
    return undefined;
  let body: unknown;
  try {
    body = JSON.parse(record.filterDigest.slice(GMAIL_FILTER_PREFIX.length));
  } catch {
    return undefined;
  }
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.hasOwn(body, "accountId")
  )
    return undefined;
  const config = decodeConfig({ ...body, accountId: target[1] });
  if (Option.isNone(config) || normalizeMailFilter(config.value) !== record.filterDigest)
    return undefined;
  return config.value;
}
