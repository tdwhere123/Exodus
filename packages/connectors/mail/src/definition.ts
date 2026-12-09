import {
  IMAP_CONNECTOR_KIND,
  IMAP_READONLY_SCOPE,
  ImapSubscriptionConfig,
  imapConfigFromRecord,
  normalizeImapTarget,
  normalizeImapFilter,
  GMAIL_CONNECTOR_KIND,
  GMAIL_OBSERVATION_SOURCE_KIND,
  GMAIL_READONLY_SCOPE,
  MailSubscriptionConfig,
  gmailConfigFromRecord,
  normalizeMailFilter,
  normalizeMailTarget,
} from "@exodus/contracts/observation";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { defineEnvironmentSource, ObservationSourceKind } from "@exodus/observation-core/source";

export {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  MailSubscriptionConfig,
  gmailConfigFromRecord,
  normalizeMailFilter,
  normalizeMailTarget,
};
export const MAIL_SOURCE_KIND = ObservationSourceKind.make(GMAIL_OBSERVATION_SOURCE_KIND);
// Shared scheduler pacing, not part of a mailbox observation identity.
export const MAIL_DEFAULT_POLL_SECONDS = 900;

const mailAccount: NonNullable<
  Parameters<typeof defineEnvironmentSource>[0]["privateExternalAccount"]
> = (record) => {
  const gmail = gmailConfigFromRecord(record);
  if (gmail !== undefined)
    return {
      connectorKind: GMAIL_CONNECTOR_KIND,
      accountId: gmail.accountId,
      requiredScope: GMAIL_READONLY_SCOPE,
    };
  const imap = imapConfigFromRecord(record);
  if (imap !== undefined)
    return {
      connectorKind: IMAP_CONNECTOR_KIND,
      accountId: imap.accountId,
      requiredScope: IMAP_READONLY_SCOPE,
    };
  return undefined;
};

export const mailSourceDefinition = defineEnvironmentSource<MailSubscriptionConfig>({
  kind: MAIL_SOURCE_KIND,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: MailSubscriptionConfig,
  supportedCoverageModes: ["latest_snapshot", "full_catchup"],
  normalizeTarget: normalizeMailTarget,
  normalizeFilter: normalizeMailFilter,
  describeSource: normalizeMailTarget,
  privateExternalAccount: mailAccount,
});

// The canonical registry has one external.mail row; the alternative driver uses its own strict config decoder.
export const imapCollectionDefinition = defineEnvironmentSource<ImapSubscriptionConfig>({
  ...mailSourceDefinition,
  configSchema: ImapSubscriptionConfig,
  normalizeTarget: normalizeImapTarget,
  normalizeFilter: normalizeImapFilter,
  describeSource: normalizeImapTarget,
});
