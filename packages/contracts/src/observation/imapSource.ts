import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";

export const IMAP_CONNECTOR_KIND = "standard-imap";
export const IMAP_READONLY_SCOPE = "imap.readonly";
const format = "imap:v1:";
const AccountId = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
);
const Mailbox = TrimmedNonEmptyString.check(Schema.isPattern(/^[\x20-\x7e]{1,255}$/));

export const ImapSubscriptionConfig = Schema.Struct({
  accountId: AccountId,
  mailbox: Mailbox,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export type ImapSubscriptionConfig = typeof ImapSubscriptionConfig.Type;
export const normalizeImapTarget = ({ accountId }: ImapSubscriptionConfig) => "imap:" + accountId;
export const normalizeImapFilter = ({ mailbox }: ImapSubscriptionConfig) =>
  format + (/^inbox$/i.test(mailbox) ? "INBOX" : mailbox);
const decode = Schema.decodeUnknownSync(ImapSubscriptionConfig);

export function imapConfigFromRecord(record: {
  readonly targetKey: string;
  readonly filterDigest: string;
}) {
  if (!record.targetKey.startsWith("imap:") || !record.filterDigest.startsWith(format))
    return undefined;
  try {
    const config = decode({
      accountId: record.targetKey.slice(5),
      mailbox: record.filterDigest.slice(format.length),
    });
    return normalizeImapTarget(config) === record.targetKey &&
      normalizeImapFilter(config) === record.filterDigest
      ? config
      : undefined;
  } catch {
    return undefined;
  }
}
