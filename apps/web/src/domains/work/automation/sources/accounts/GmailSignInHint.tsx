import { FormRow } from "~/ui/form/FormRow";
import { Input } from "~/ui/primitives/input";
import { T } from "gt-react";
import type { ExternalSignInState } from "../externalAccountModel";

export function GoogleConnectorHint({
  gmail,
  signIn,
  desktop,
  renewing,
  waiting,
  manualRedirect,
}: {
  readonly gmail: boolean;
  readonly signIn: ExternalSignInState;
  readonly desktop: boolean;
  readonly renewing: boolean;
  readonly waiting: boolean;
  readonly manualRedirect: boolean;
}) {
  if (waiting) {
    return (
      <>
        {renewing ? (
          <T>Finish Google sign-in for the original mailbox, or cancel in your browser.</T>
        ) : (
          <T>
            Finish Google sign-in on the host computer. Disconnect the pending account to cancel.
          </T>
        )}{" "}
        <T>
          Windows-to-WSL sign-in uses a private desktop connection. If the tab closed, reopen
          sign-in on this computer within 10 minutes.
        </T>
      </>
    );
  }
  if (!gmail && signIn === "desktop")
    return (
      <T>Sign in on the host computer. Calendar will connect automatically when you return.</T>
    );
  if (signIn === "desktop")
    return <T>Sign in on the host computer. Gmail will connect automatically when you return.</T>;
  if (signIn === "invalid-desktop-client")
    return <T>Enter a Google Desktop client ID, or set your own redirect URI.</T>;
  if (signIn === "needs-redirect")
    return <T>Add a redirect URI in advanced settings before sign-in.</T>;
  if (signIn === "ready")
    return <T>A client ID from advanced settings will be used for this sign-in.</T>;
  if (manualRedirect) return <T>Enter your own client ID for a custom redirect URI.</T>;
  if (!gmail) return <T>Configure a Google Calendar desktop client in advanced settings.</T>;
  if (!desktop)
    return (
      <T>Update this host for automatic Gmail sign-in, or use a custom client and redirect URI.</T>
    );
  return (
    <T>
      This host has no Gmail client. Use a build with Gmail enabled or configure a desktop client
      below.
    </T>
  );
}

export function GoogleConnectorFields({
  gmail,
  desktop,
  scopeLabel,
  locked,
  subject,
  setSubject,
  clientId,
  setClientId,
  redirectUri,
  setRedirectUri,
}: {
  readonly gmail: boolean;
  readonly desktop: boolean;
  readonly scopeLabel: string;
  readonly locked: boolean;
  readonly subject: string;
  readonly setSubject: (value: string) => void;
  readonly clientId: string;
  readonly setClientId: (value: string) => void;
  readonly redirectUri: string;
  readonly setRedirectUri: (value: string) => void;
}) {
  return (
    <>
      {gmail && <FormRow label={<T>Read-only scope</T>} description={scopeLabel} />}
      <FormRow
        label={<T>Client ID</T>}
        htmlFor="external-account-client-id"
        description={
          desktop && !gmail ? (
            <T>
              Use a Google Calendar desktop client ID or set EXODUS_CALENDAR_OAUTH_CLIENT_ID on the
              host.
            </T>
          ) : desktop ? (
            <T>
              Use a Google Desktop client ID, not a password or secret. For a persistent setup, set
              EXODUS_GMAIL_OAUTH_CLIENT_ID on the host and restart it.
            </T>
          ) : (
            <T>Bring your own OAuth client ID. It is not a hosted Exodus client.</T>
          )
        }
        control={
          <Input
            id="external-account-client-id"
            size="sm"
            value={clientId}
            onValueChange={setClientId}
            autoComplete="off"
          />
        }
      />
      <FormRow
        label={<T>Redirect URI</T>}
        htmlFor="external-account-redirect"
        description={
          desktop ? <T>Leave blank for automatic sign-in on the host computer.</T> : null
        }
        control={
          <Input
            id="external-account-redirect"
            size="sm"
            value={redirectUri}
            onValueChange={setRedirectUri}
            autoComplete="off"
          />
        }
      />
      <FormRow
        label={<T>Account label</T>}
        htmlFor="external-account-subject"
        control={
          <Input
            id="external-account-subject"
            size="sm"
            disabled={locked}
            value={subject}
            onValueChange={setSubject}
          />
        }
      />
    </>
  );
}
