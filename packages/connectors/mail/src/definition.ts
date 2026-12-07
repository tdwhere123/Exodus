import {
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

export const mailSourceDefinition = defineEnvironmentSource<MailSubscriptionConfig>({
  kind: MAIL_SOURCE_KIND,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  configSchema: MailSubscriptionConfig,
  supportedCoverageModes: ["latest_snapshot", "full_catchup"],
  normalizeTarget: normalizeMailTarget,
  normalizeFilter: normalizeMailFilter,
  describeSource: normalizeMailTarget,
  privateExternalAccount: (record) => {
    const config = gmailConfigFromRecord(record);
    return config === undefined ? undefined : {
      connectorKind: GMAIL_CONNECTOR_KIND, accountId: config.accountId, requiredScope: GMAIL_READONLY_SCOPE,
    };
  },
});
