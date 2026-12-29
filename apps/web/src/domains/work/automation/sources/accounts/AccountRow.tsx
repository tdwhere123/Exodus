import {
  GMAIL_CONNECTOR_KIND,
  IMAP_CONNECTOR_KIND,
  type ExternalAccountPublic,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import { T } from "gt-react";

import { Button } from "~/ui/primitives/button";
import { canRetryCalendar, canRetryGmail, type InboxAction } from "../externalAccountModel";
import { ExternalCollectionStatus } from "./ExternalCollectionStatus";

export function AccountRow({
  account,
  subscriptions,
  busy,
  onTest,
  onRevoke,
  onRenew,
  renewDisabled,
  inboxAction,
  onFollowInbox,
}: {
  readonly account: ExternalAccountPublic;
  readonly subscriptions: readonly ObservationSubscription[];
  readonly busy: boolean;
  readonly onTest: () => void;
  readonly onRevoke: () => void;
  readonly onRenew?: () => void;
  readonly renewDisabled?: boolean;
  readonly inboxAction?: InboxAction | null;
  readonly onFollowInbox?: () => void;
}) {
  const gmail = account.connectorKind === GMAIL_CONNECTOR_KIND;
  const imap = account.connectorKind === IMAP_CONNECTOR_KIND;
  const linked = subscriptions.filter(
    (subscription) => subscription.credentialScopeKey === account.credentialScopeKey,
  );
  return (
    <li data-slot="external-account-row" data-status={account.status}>
      <p>
        {gmail ? (
          <>
            <strong>{account.subject}</strong>
            {" · "}
            {account.status === "active" ? (
              <T>Connected</T>
            ) : account.status === "revoked" ? (
              <T>Disconnected</T>
            ) : (
              <T>Authorization required</T>
            )}
          </>
        ) : (
          <>
            <T>Account</T> {account.subject} · {imap ? "IMAP" : account.connectorKind}
            {" · "}
            {imap && account.status === "active" ? <T>Registered</T> : account.status}
          </>
        )}
      </p>
      {!gmail && (
        <p>
          <T>Scopes</T> {account.scopes.join(", ")}
        </p>
      )}
      {account.collections?.length ? (
        <ExternalCollectionStatus collections={account.collections} />
      ) : null}
      {account.status === "revoked" && linked.length > 0 ? (
        <p role="status">
          <T>
            These subscriptions keep their saved status. Collection cannot continue because the
            credential is revoked.
          </T>{" "}
          {linked.map((subscription) => subscription.targetKey).join(", ")}
        </p>
      ) : null}
      {account.connectorKind === GMAIL_CONNECTOR_KIND &&
        account.status !== "revoked" &&
        account.gmailGrantRevision === undefined &&
        (account.collections?.length ?? 0) > 0 && (
          <p>
            <T>
              This mailbox was not verified. Add a new Gmail connection and choose its subscriptions
              separately.
            </T>
          </p>
        )}
      <div className="flex flex-wrap gap-2">
        {inboxAction === "saving" && (
          <span role="status">
            <T>Saving INBOX subscription…</T>
          </span>
        )}
        {inboxAction === "saved" && (
          <span role="status">
            <T>Private INBOX subscription saved.</T>
          </span>
        )}
        {inboxAction === "paused" && (
          <span role="status">
            <T>INBOX is already subscribed and remains paused.</T>
          </span>
        )}
        {inboxAction === "unknown" && (
          <span role="status">
            <T>INBOX subscription not confirmed.</T>
          </span>
        )}
        {inboxAction === "failed" && (
          <span role="alert">
            <T>Gmail is connected. INBOX could not be added.</T>
          </span>
        )}
        {onFollowInbox &&
          (inboxAction === "follow" || inboxAction === "unknown" || inboxAction === "failed") && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy || renewDisabled}
              onClick={onFollowInbox}
            >
              {inboxAction === "unknown" ? (
                <T>Check INBOX request</T>
              ) : (
                <T>Follow INBOX privately</T>
              )}
            </Button>
          )}
        {(canRetryCalendar(account) ||
          (gmail &&
            account.status !== "revoked" &&
            (account.gmailGrantRevision !== undefined || canRetryGmail(account)))) &&
          onRenew && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy || renewDisabled}
              onClick={onRenew}
            >
              {canRetryCalendar(account) ? (
                <>
                  <T>Retry</T>
                  {" · "}
                  <T>Google Calendar</T>
                </>
              ) : canRetryGmail(account) ? (
                <T>Retry Gmail</T>
              ) : (
                <T>Reauthorize Gmail</T>
              )}
            </Button>
          )}
        {imap || account.status !== "active" ? null : (
          <Button type="button" size="xs" variant="secondary" disabled={busy} onClick={onTest}>
            <T>Test connection</T>
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={busy || account.status === "revoked"}
          onClick={onRevoke}
        >
          <T>Disconnect</T>
        </Button>
      </div>
    </li>
  );
}
