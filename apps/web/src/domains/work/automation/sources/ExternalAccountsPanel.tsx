import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { configuredSecretSources } from "@exodus/client-runtime/access";
import {
  GMAIL_OBSERVATION_SOURCE_KIND,
  GMAIL_CONNECTOR_KIND,
  IMAP_CONNECTOR_KIND,
  type ExternalAccountImapCreateRequest,
  type ExternalAccountPublic,
} from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useContext, useState, type ReactNode } from "react";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";

import { readLocalApi } from "~/host/localApi";
import { useExternalAccountsHost } from "./accounts/useExternalAccountsHost";
import { withUiCleanup } from "~/ui/withUiCleanup";
import { useObservationSourceCatalog } from "~/domains/environment/observation/observationQueries";
import {
  beginExternalAccountAuthorization,
  completeExternalAccountAuthorization,
  createExternalAccount,
  revokeExternalAccount,
  testExternalAccountConnection,
} from "~/domains/environment/observation/observationQueries";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusObservationProjection } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  EXTERNAL_ACCOUNT_CONNECTORS,
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_TOKEN_URL,
  canRetryGmail,
  externalSignInState,
  gmailDesktopUrl,
  makeExternalAccountId,
  type ExternalConnectorKind,
} from "./externalAccountModel";
import { catalogCollectsCalendarOrMail } from "./subscriptionSourceConfig";
import { IntegrationGrid, IntegrationItem } from "~/ui/form/IntegrationGrid";
import { ServiceMark } from "~/ui/brand/ServiceMark";
import { Envelope } from "~/ui/icons";
import { ManualAuthorization } from "./accounts/ManualAuthorization";
import { GmailSignInHint } from "./accounts/GmailSignInHint";
import { AccountRow } from "./accounts/AccountRow";
import { ExternalMcpHost } from "./ExternalMcpSettings";
import { ImapAccountForm } from "./ImapAccountForm";

const nullConfig = Atom.make(null);

function commandFailure(result: {
  readonly _tag: string;
  readonly cause?: unknown;
}): string | null {
  if (result._tag !== "Failure") return null;
  const squashed = Cause.squash(result.cause as Cause.Cause<unknown>);
  if (squashed instanceof Error && squashed.message.trim().length > 0) return squashed.message;
  if (typeof squashed === "object" && squashed !== null && "reason" in squashed) {
    return String(squashed.reason);
  }
  return null;
}

export { AccountRow, ExternalMcpHost };
export type { ExternalMcpInventory } from "./ExternalMcpSettings";
export { SubscriptionSourceFields } from "./SubscriptionSourceFields";
export { emptySubscriptionSourceDraft } from "./subscriptionSourceConfig";

export function ExternalAccountsSettingsGate({
  environmentId,
  heading: customHeading,
}: {
  readonly heading?: ReactNode;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const heading = customHeading ?? <T>External accounts</T>;
  const registry = useContext(RegistryContext);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const selected = environmentId === undefined ? primaryEnvironmentId : environmentId;
  if (registry == null || selected === null) {
    return (
      <FormSection title={heading}>
        <p role="status">
          <T>Connect to a workspace host to manage external accounts.</T>
        </p>
      </FormSection>
    );
  }
  return <ExternalAccountsForHost key={selected} environmentId={selected} heading={heading} />;
}

function ExternalAccountsForHost({
  environmentId,
  heading,
}: {
  readonly heading: ReactNode;
  readonly environmentId: EnvironmentId | null;
}) {
  const t = useMessages();
  const observation = useExodusObservationProjection(environmentId);
  const catalog = useObservationSourceCatalog(environmentId !== null, environmentId);
  const serverConfig = useAtomValue(
    environmentId === null ? nullConfig : serverEnvironment.configValueAtom(environmentId),
  );
  const secretSources =
    serverConfig === null ? [] : configuredSecretSources(serverConfig.settings.secretProviders, t);
  const createAccount = useAtomCommand(createExternalAccount, { reportFailure: false });
  const revokeAccount = useAtomCommand(revokeExternalAccount, { reportFailure: false });
  const beginAuthorization = useAtomCommand(beginExternalAccountAuthorization, {
    reportFailure: false,
  });
  const completeAuthorization = useAtomCommand(completeExternalAccountAuthorization, {
    reportFailure: false,
  });
  const testConnection = useAtomCommand(testExternalAccountConnection, { reportFailure: false });

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [clientId, setClientId] = useState("");
  const [redirectUri, setRedirectUri] = useState("");
  const [connectorKind, setConnectorKind] = useState<
    ExternalConnectorKind | typeof IMAP_CONNECTOR_KIND | null
  >(null);
  const [subject, setSubject] = useState("");
  const [selectedGmailId, setSelectedGmailId] = useState<string | null>(null);
  const [pending, setPending] = useState<{ url: string; state: string; accountId: string } | null>(
    null,
  );
  const [handoff, setHandoff] = useState<{ accountId: string; url: string } | null>(null);

  const { accountList, refreshAccounts, reservePopup, releasePopup, isMounted } =
    useExternalAccountsHost(environmentId, (outcome) => {
      setHandoff(null);
      if (outcome === "connected" || outcome === "renewed") {
        setActionError(null);
        setSelectedGmailId(null);
        setActionNote(
          outcome === "renewed"
            ? t(msg("Gmail authorization updated. Your subscriptions are unchanged."))
            : t(msg("Gmail is connected. Add a subscription to start following mail.")),
        );
      } else if (outcome === "unchanged") {
        setActionError(
          t(msg("Gmail authorization was not updated. Choose the original mailbox and try again.")),
        );
      } else {
        setActionError(t(msg("Google sign-in ended without connecting Gmail. Try again.")));
      }
    });
  const accounts = accountList.status === "ready" ? accountList.accounts : [];
  const selectedGmail = accounts.find(
    (account) =>
      account.accountId === selectedGmailId &&
      account.connectorKind === GMAIL_CONNECTOR_KIND &&
      (account.gmailGrantRevision !== undefined || canRetryGmail(account)),
  );
  const renewal = selectedGmail?.gmailGrantRevision !== undefined ? selectedGmail : undefined;
  const retry = selectedGmail && !renewal;
  const selectionUnavailable = selectedGmailId !== null && !selectedGmail;
  const gmailDesktop =
    accountList.status === "ready" && connectorKind === GMAIL_CONNECTOR_KIND
      ? accountList.gmailDesktop
      : undefined;
  const signIn = externalSignInState({ clientId, redirectUri, gmailDesktop });
  const connector =
    EXTERNAL_ACCOUNT_CONNECTORS.find((item) => item.connectorKind === connectorKind) ??
    EXTERNAL_ACCOUNT_CONNECTORS[0];
  const accountsRegistered = catalogCollectsCalendarOrMail(catalog.sources);
  const mailRegistered =
    catalog.sources?.some((entry) => entry.kind === GMAIL_OBSERVATION_SOURCE_KIND) === true;

  const waiting = gmailDesktop?.waitingFor;
  const waitingForRenewal = accounts.some(
    (account) => account.accountId === waiting && account.gmailGrantRevision !== undefined,
  );
  const needsSetup = gmailDesktop?.configured === false && !clientId.trim() && !redirectUri.trim();
  const mayConnect =
    accountList.status === "ready" &&
    !busy &&
    !pending &&
    !selectionUnavailable &&
    !waiting &&
    (signIn === "desktop" || signIn === "ready");

  async function openConsent(url: string, popup: ReturnType<typeof reservePopup>) {
    const api = window.desktopBridge && readLocalApi();
    const opened = popup
      ? popup.openAuthorization(url)
      : api &&
        (await api.shell.openExternal(url).then(
          () => true,
          () => false,
        ));
    if (isMounted()) {
      setActionError(opened ? null : t(msg("Could not open Google sign-in. Try again.")));
    }
  }

  async function reopenConsent() {
    if (busy || !handoff || waiting !== handoff.accountId) return;
    const popup = !window.desktopBridge ? reservePopup() : null;
    if (!window.desktopBridge && !popup) {
      setActionError(t(msg("Allow pop-ups for Exodus and try signing in with Google again.")));
      return;
    }
    setBusy(true);
    return withUiCleanup(
      () => openConsent(handoff.url, popup),
      () => {
        releasePopup();
        setBusy(false);
      },
    );
  }

  async function beginSignIn() {
    if (environmentId === null || !mayConnect) return;
    const automatic = signIn === "desktop";
    const browserSignIn = automatic && !window.desktopBridge;
    const popup = browserSignIn ? reservePopup() : null;
    if (browserSignIn && !popup) {
      setActionError(t(msg("Allow pop-ups for Exodus and try signing in with Google again.")));
      return;
    }
    setBusy(true);
    setActionError(null);
    setActionNote(null);
    return withUiCleanup(
      async () => {
        const accountId =
          selectedGmail?.accountId ?? makeExternalAccountId(connector.connectorKind);
        if (!selectedGmail) {
          const label =
            subject.trim() ||
            (connector.connectorKind === GMAIL_CONNECTOR_KIND
              ? t(msg("Gmail account {number}"), {
                  number:
                    accounts.filter((account) => account.connectorKind === GMAIL_CONNECTOR_KIND)
                      .length + 1,
                })
              : connector.scopeLabel);
          const created = await createAccount({
            environmentId,
            input: {
              accountId,
              connectorKind: connector.connectorKind,
              subject: label,
              scopes: [connector.scope],
              authorizeUrl: GOOGLE_AUTHORIZE_URL,
              tokenUrl: GOOGLE_TOKEN_URL,
            },
          });
          if (!isMounted()) return;
          const createFailed = commandFailure(created);
          if (createFailed !== null || created._tag === "Failure") {
            setActionError(createFailed ?? t(msg("The account could not be created.")));
            return;
          }
        }
        // Preserve the pending registration across declines and start failures.
        if (automatic) setSelectedGmailId(accountId);
        const started = await beginAuthorization({
          environmentId,
          input: automatic
            ? {
                accountId,
                callback: "gmail_desktop",
                ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
              }
            : {
                accountId,
                authorizeUrl: GOOGLE_AUTHORIZE_URL,
                tokenUrl: GOOGLE_TOKEN_URL,
                clientId: clientId.trim(),
                redirectUri: redirectUri.trim(),
                scopes: [connector.scope],
              },
        });
        if (!isMounted()) return;
        const startFailed = commandFailure(started);
        if (startFailed !== null || started._tag === "Failure") {
          setActionError(
            automatic
              ? t(
                  msg(
                    "Gmail sign-in could not start. Refresh to check for another sign-in or retry on the host.",
                  ),
                )
              : (startFailed ?? t(msg("Sign-in could not be started."))),
          );
          await refreshAccounts();
          return;
        }
        if (automatic) {
          const url = gmailDesktopUrl(started.value.authorizationUrl, started.value.state);
          if (url) {
            setHandoff({ accountId, url });
            await openConsent(url, popup);
          } else {
            setActionError(
              t(msg("The host returned an invalid Gmail sign-in link. Refresh and try again.")),
            );
          }
          await refreshAccounts({ accountId, previous: renewal?.gmailGrantRevision });
          return;
        }
        setPending({ accountId, url: started.value.authorizationUrl, state: started.value.state });
        await refreshAccounts();
      },
      () => {
        releasePopup();
        setBusy(false);
      },
    );
  }

  async function finishSignIn(code: string) {
    if (environmentId === null || !pending) return;
    if (code.trim().length === 0) return;
    setBusy(true);
    setActionError(null);
    return withUiCleanup(
      async () => {
        const completed = await completeAuthorization({
          environmentId,
          input: { accountId: pending.accountId, code: code.trim(), state: pending.state },
        });
        const failed = commandFailure(completed);
        if (failed !== null || completed._tag === "Failure") {
          setActionError(failed ?? t(msg("Sign-in could not be completed.")));
          return;
        }
        setPending(null);
        setSelectedGmailId(null);
        setActionNote(t(msg("The external account is connected. Tokens stay on this host.")));
        await refreshAccounts();
      },
      () => {
        setBusy(false);
      },
    );
  }

  async function registerImap(
    input: typeof ExternalAccountImapCreateRequest.Type,
  ): Promise<boolean> {
    if (environmentId === null || busy) return false;
    setBusy(true);
    setActionError(null);
    setActionNote(null);
    return withUiCleanup(
      async () => {
        const result = await createAccount({ environmentId, input });
        if (result._tag === "Failure") {
          setActionError(
            t(msg("IMAP registration failed. Check the hostname and secret reference.")),
          );
          return false;
        }
        setConnectorKind(null);
        setActionNote(
          t(msg("IMAP is registered. Connection is checked on the first mailbox poll.")),
        );
        await refreshAccounts();
        return true;
      },
      () => {
        setBusy(false);
      },
    );
  }

  async function onTest(accountId: string) {
    if (environmentId === null) return;
    setBusy(true);
    setActionError(null);
    return withUiCleanup(
      async () => {
        const result = await testConnection({ environmentId, input: { accountId } });
        const failed = commandFailure(result);
        if (failed !== null || result._tag === "Failure") {
          setActionError(failed ?? t(msg("The connection test failed.")));
          return;
        }
        setActionNote(
          result.value.ok
            ? t(msg("Connection test succeeded. No mailbox or calendar was collected."))
            : t(msg("The connection test failed.")),
        );
      },
      () => {
        setBusy(false);
      },
    );
  }

  async function onRevoke(accountId: string) {
    if (environmentId === null) return;
    setBusy(true);
    setActionError(null);
    return withUiCleanup(
      async () => {
        const result = await revokeAccount({ environmentId, input: { accountId } });
        const failed = commandFailure(result);
        if (failed !== null || result._tag === "Failure") {
          setActionError(failed ?? t(msg("The account could not be disconnected.")));
          return;
        }
        if (selectedGmailId === accountId) setSelectedGmailId(null);
        if (handoff?.accountId === accountId) setHandoff(null);
        setActionNote(
          accounts.some(
            (account) =>
              account.accountId === accountId && account.connectorKind === IMAP_CONNECTOR_KIND,
          )
            ? t(msg("IMAP is disconnected. The original entry stays in your secret provider."))
            : t(msg("The account is disconnected. Saved secrets were cleared.")),
        );
        await refreshAccounts();
      },
      () => {
        setBusy(false);
      },
    );
  }

  const subscriptions = Object.values(observation.state.subscriptions);
  function toggle(kind: NonNullable<typeof connectorKind>, renew?: ExternalAccountPublic) {
    setSelectedGmailId(renew?.accountId ?? null);
    setConnectorKind(renew ? GMAIL_CONNECTOR_KIND : kind === connectorKind ? null : kind);
    setAdvancedOpen(
      !!renew && !(accountList.status === "ready" && accountList.gmailDesktop?.configured),
    );
    setActionError(null);
    setActionNote(null);
    setSubject(renew?.subject ?? "");
    setClientId("");
    setRedirectUri("");
  }

  return (
    <FormSection
      title={heading}
      action={
        environmentId !== null ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy || environmentId === null || accountList.status === "loading"}
            onClick={() => void refreshAccounts()}
          >
            {accountList.status === "error" ? <T>Retry</T> : <T>Refresh</T>}
          </Button>
        ) : undefined
      }
    >
      <IntegrationGrid>
        {EXTERNAL_ACCOUNT_CONNECTORS.map((item) => {
          const gmail = item.connectorKind === "google-gmail";
          const name = gmail ? t(msg("Gmail")) : t(msg("Google Calendar"));
          return (
            <IntegrationItem
              key={item.connectorKind}
              icon={<ServiceMark service={gmail ? "gmail" : "calendar"} />}
              title={name}
              label={name}
              description={
                gmail
                  ? accountList.status === "ready" && accountList.gmailDesktop?.waitingFor
                    ? t(msg("Waiting for Google sign-in…"))
                    : accountList.status === "ready" &&
                        accountList.gmailDesktop?.configured === false
                      ? t(msg("Set up read-only Gmail access"))
                      : t(msg("Follow mail by sender or label"))
                  : t(msg("Follow upcoming events and changes"))
              }
              open={connectorKind === item.connectorKind}
              installed={accounts.some(
                (account) =>
                  account.connectorKind === item.connectorKind && account.status === "active",
              )}
              disabled={busy || pending !== null}
              onToggle={() => toggle(item.connectorKind)}
            >
              {gmail ? (
                <p>
                  <T>
                    Gmail is separate from Google profile sign-in. Exodus can read mail but cannot
                    send or change it.
                  </T>
                </p>
              ) : (
                <>
                  <FormRow label={<T>Read-only scope</T>} description={connector.scopeLabel} />
                  <p>
                    <T>
                      Calendar and mail accounts are separate from the Google profile in Personal
                      Center. Calendar and mailbox collection is read-only.
                    </T>
                  </p>
                </>
              )}
              {renewal && (
                <p role="status">
                  <T>To keep your subscriptions, authorize the original Gmail mailbox.</T>{" "}
                  {renewal.subject}
                </p>
              )}
              <p role="status" data-slot="external-account-signin">
                {accountList.status === "loading" ? (
                  <T>Loading…</T>
                ) : accountList.status === "error" ? (
                  <T>External accounts could not be loaded.</T>
                ) : gmail ? (
                  <GmailSignInHint
                    signIn={signIn}
                    desktop={!!gmailDesktop}
                    renewing={waitingForRenewal}
                    waiting={!!waiting}
                    manualRedirect={!!redirectUri.trim()}
                  />
                ) : signIn === "unavailable" ? (
                  <T>Sign-in is unavailable. No supported OAuth client is configured.</T>
                ) : signIn === "needs-redirect" ? (
                  <T>Add a redirect URI in advanced settings before sign-in.</T>
                ) : (
                  <T>A client ID from advanced settings will be used for this sign-in.</T>
                )}
              </p>
              {environmentId !== null && (
                <p role="status">
                  {catalog.status === "loading" ? (
                    <T>Loading…</T>
                  ) : catalog.status !== "ready" ? (
                    <T>
                      The source catalog is unavailable. Connect to the host to check available
                      sources.
                    </T>
                  ) : gmail ? (
                    mailRegistered ? (
                      <T>
                        After connecting, add a mail subscription to choose which messages appear in
                        your inbox.
                      </T>
                    ) : (
                      <T>
                        This host cannot collect mail. Connecting an account alone will not add
                        messages to your inbox.
                      </T>
                    )
                  ) : accountsRegistered ? (
                    <T>
                      A calendar or mail connector is registered. Create its subscription from the
                      source list. This panel does not store mailbox passwords.
                    </T>
                  ) : (
                    <T>
                      Calendar and mail collection is not registered, so no calendar or mailbox is
                      collected.
                    </T>
                  )}
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                {waiting ? (
                  handoff?.accountId === waiting && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void reopenConsent()}
                    >
                      <T>Reopen Google sign-in</T>
                    </Button>
                  )
                ) : (
                  <>
                    {(!needsSetup || advancedOpen) && (
                      <Button
                        type="button"
                        size="sm"
                        variant={gmail ? "default" : "secondary"}
                        disabled={!mayConnect}
                        onClick={() => void beginSignIn()}
                      >
                        {renewal ? (
                          <T>Confirm reauthorization</T>
                        ) : retry ? (
                          <T>Retry sign-in</T>
                        ) : gmail ? (
                          <T>Connect Gmail</T>
                        ) : (
                          <T>Begin sign-in</T>
                        )}
                      </Button>
                    )}
                    {selectedGmailId !== null && !pending && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => toggle(GMAIL_CONNECTOR_KIND)}
                      >
                        <T>Cancel</T>
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant={needsSetup && !advancedOpen ? "secondary" : "ghost"}
                      aria-expanded={advancedOpen}
                      disabled={busy || !!pending || accountList.status !== "ready"}
                      onClick={() => setAdvancedOpen((open) => !open)}
                    >
                      {needsSetup && !advancedOpen ? (
                        <T>Configure Gmail</T>
                      ) : (
                        <T>Advanced settings</T>
                      )}
                    </Button>
                  </>
                )}
              </div>
              <RevealDisclosure open={advancedOpen && !waiting}>
                {gmail && (
                  <FormRow label={<T>Read-only scope</T>} description={connector.scopeLabel} />
                )}
                <FormRow
                  label={<T>Client ID</T>}
                  htmlFor="external-account-client-id"
                  description={
                    gmailDesktop ? (
                      <T>
                        Use a Google Desktop client ID, not a password or secret. For a persistent
                        setup, set EXODUS_GMAIL_OAUTH_CLIENT_ID on the host and restart it.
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
                    gmailDesktop ? (
                      <T>Leave blank for automatic sign-in on the host computer.</T>
                    ) : null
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
                      disabled={selectedGmailId !== null}
                      value={subject}
                      onValueChange={setSubject}
                    />
                  }
                />
              </RevealDisclosure>

              {pending ? (
                <ManualAuthorization
                  url={pending.url}
                  busy={busy}
                  onComplete={finishSignIn}
                  onCancel={() => {
                    setPending(null);
                    setActionError(null);
                  }}
                />
              ) : null}
            </IntegrationItem>
          );
        })}
        {mailRegistered && environmentId !== null ? (
          <IntegrationItem
            title={t(msg("IMAP"))}
            label={t(msg("Add IMAP account"))}
            icon={<Envelope size={22} aria-hidden />}
            description={t(msg("Connect another mailbox"))}
            open={connectorKind === IMAP_CONNECTOR_KIND}
            installed={accounts.some(
              (account) =>
                account.connectorKind === IMAP_CONNECTOR_KIND && account.status === "active",
            )}
            disabled={busy || pending !== null}
            onToggle={() => toggle(IMAP_CONNECTOR_KIND)}
          >
            <ImapAccountForm
              key={environmentId}
              sources={secretSources}
              disabled={busy}
              onRegister={registerImap}
            />
          </IntegrationItem>
        ) : null}
      </IntegrationGrid>
      {actionError ? (
        <Alert variant="error">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}
      {actionNote ? <p role="status">{actionNote}</p> : null}

      {environmentId === null ? (
        <p role="status">
          <T>Connect to a workspace host to manage external accounts.</T>
        </p>
      ) : accountList.status === "loading" ? (
        <p role="status">
          <T>Loading…</T>
        </p>
      ) : accountList.status === "error" ? (
        <Alert variant="error">
          <AlertDescription>
            <T>External accounts could not be loaded.</T>
          </AlertDescription>
        </Alert>
      ) : accounts.length === 0 ? (
        <p role="status">
          <T>No external accounts yet.</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-slot="external-account-list">
          {accounts.map((account) => (
            <AccountRow
              key={account.accountId}
              account={account}
              subscriptions={subscriptions}
              busy={busy}
              onTest={() => void onTest(account.accountId)}
              onRevoke={() => void onRevoke(account.accountId)}
              onRenew={() => toggle(GMAIL_CONNECTOR_KIND, account)}
              renewDisabled={pending !== null || !!accountList.gmailDesktop?.waitingFor}
            />
          ))}
        </ul>
      )}
    </FormSection>
  );
}
