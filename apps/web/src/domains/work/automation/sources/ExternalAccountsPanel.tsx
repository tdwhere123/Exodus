import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { configuredSecretSources } from "@exodus/client-runtime/access";
import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  GMAIL_OBSERVATION_SOURCE_KIND,
  GMAIL_CONNECTOR_KIND,
  IMAP_CONNECTOR_KIND,
  type ExternalAccountImapCreateRequest,
  type ExternalAccountPublic,
} from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { isLocalLoopbackHost } from "@exodus/shared/hostClassification";
import { T, msg, useMessages } from "gt-react";
import { useContext, useState, type ReactNode } from "react";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { usePreparedConnection } from "~/environments/access";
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
import { newExodusRequestId, useExodusObservationProjection } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";
import { FormSection } from "~/ui/form/FormSection";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";

import {
  EXTERNAL_ACCOUNT_CONNECTORS,
  GOOGLE_AUTHORIZE_URL,
  GOOGLE_TOKEN_URL,
  canFollowInbox,
  canRetryCalendar,
  canRetryGmail,
  externalSignInState,
  googleConnectorDesktopUrl,
  makeExternalAccountId,
  type ExternalConnectorKind,
  type GoogleAttempt,
} from "./externalAccountModel";
import { IntegrationGrid, IntegrationItem } from "~/ui/form/IntegrationGrid";
import { ServiceMark } from "~/ui/brand/ServiceMark";
import { Envelope } from "~/ui/icons";
import { ManualAuthorization } from "./accounts/ManualAuthorization";
import {
  GoogleCollectionHint,
  GoogleConnectorHint,
  GoogleConnectorFields,
} from "./accounts/GmailSignInHint";
import { AccountRow } from "./accounts/AccountRow";
import { ExternalMcpHost } from "./ExternalMcpSettings";
import { ImapAccountForm } from "./ImapAccountForm";
import { isDesktopPlatform } from "~/platform/platformBridge";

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
  const observation = useExodusObservationProjection(environmentId, undefined, ["subscriptions"]);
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
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [includeInbox, setIncludeInbox] = useState(false);
  const [pending, setPending] = useState<{
    url: string;
    state: string;
    attempt: GoogleAttempt;
  } | null>(null);
  const [handoff, setHandoff] = useState<{ accountId: string; url: string } | null>(null);

  const mailRegistered =
    catalog.status === "ready" &&
    catalog.sources?.some((entry) => entry.kind === GMAIL_OBSERVATION_SOURCE_KIND) === true;
  const inboxReady = mailRegistered && observation.status === "ready";
  const {
    accountList,
    refreshAccounts,
    reservePopup,
    releasePopup,
    isMounted,
    inboxAction,
    followInbox,
    savingInbox,
    subscriptions,
  } = useExternalAccountsHost(environmentId, observation.state, inboxReady, (outcome, calendar) => {
    setHandoff(null);
    if (outcome === "connected" || outcome === "renewed") {
      setActionError(null);
      setSelectedAccountId(null);
      setActionNote(
        calendar
          ? t(msg("Google Calendar is connected. Add a subscription to follow events."))
          : outcome === "renewed"
            ? t(msg("Gmail authorization updated. Your subscriptions are unchanged."))
            : t(msg("Gmail is connected.")),
      );
    } else if (outcome === "mismatched") {
      setActionError(t(msg("Could not verify the Gmail account. Refresh and try again.")));
    } else if (outcome === "unchanged") {
      setActionError(
        t(msg("Gmail authorization was not updated. Choose the original mailbox and try again.")),
      );
    } else {
      setActionError(
        calendar
          ? t(msg("Google Calendar was not connected. Try again."))
          : t(msg("Google sign-in ended without connecting Gmail. Try again.")),
      );
    }
  });
  const accounts = accountList.status === "ready" ? accountList.accounts : [];
  const selectedAccount = accounts.find(
    (account) =>
      account.accountId === selectedAccountId &&
      account.connectorKind === connectorKind &&
      (account.gmailGrantRevision !== undefined ||
        canRetryGmail(account) ||
        canRetryCalendar(account)),
  );
  const renewal = selectedAccount?.gmailGrantRevision !== undefined ? selectedAccount : undefined;
  const retry = selectedAccount && !renewal;
  const selectionUnavailable = selectedAccountId !== null && !selectedAccount;
  const calendar = connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND;
  // A remote host can listen on its own loopback, but a browser redirect lands on this machine.
  const target = Option.getOrNull(usePreparedConnection(environmentId))?.target;
  const localCallback =
    target &&
    (target._tag === "PrimaryConnectionTarget"
      ? isLocalLoopbackHost(new URL(target.httpBaseUrl).hostname) &&
        isLocalLoopbackHost(new URL(target.wsBaseUrl).hostname)
      : isDesktopPlatform() && isDesktopLocalConnectionTarget(target));
  const gmailHost = accountList.status === "ready" ? accountList.gmailDesktop : undefined;
  const calendarHost = accountList.status === "ready" ? accountList.calendarDesktop : undefined;
  function desktopClientFor(kind: typeof connectorKind) {
    if (!localCallback) return;
    if (kind === GMAIL_CONNECTOR_KIND) return gmailHost;
    return kind === CALENDAR_GOOGLE_CONNECTOR_KIND ? calendarHost : undefined;
  }
  const desktopClient = desktopClientFor(connectorKind);
  const waitingAny = !!(calendarHost?.waitingFor || gmailHost?.waitingFor);
  const signIn = externalSignInState({ clientId, redirectUri, desktopClient });
  const connector =
    EXTERNAL_ACCOUNT_CONNECTORS.find((item) => item.connectorKind === connectorKind) ??
    EXTERNAL_ACCOUNT_CONNECTORS[0];

  const waiting = (calendar ? calendarHost : gmailHost)?.waitingFor;
  const waitingForRenewal = accounts.some(
    (account) => account.accountId === waiting && account.gmailGrantRevision !== undefined,
  );
  const needsSetup = !desktopClient?.configured && !clientId.trim() && !redirectUri.trim();
  const mayConnect =
    accountList.status === "ready" &&
    !busy &&
    !savingInbox &&
    !pending &&
    !selectionUnavailable &&
    !waitingAny &&
    (signIn === "desktop" || signIn === "ready");

  async function openConsent(url: string, popup: ReturnType<typeof reservePopup>) {
    const api = isDesktopPlatform() && readLocalApi();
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
    const popup = !isDesktopPlatform() ? reservePopup() : null;
    if (!isDesktopPlatform() && !popup) {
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
    const browserSignIn = automatic && !isDesktopPlatform();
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
          selectedAccount?.accountId ?? makeExternalAccountId(connector.connectorKind);
        const following = includeInbox && !calendar && !renewal && inboxReady;
        let registration = selectedAccount;
        if (!selectedAccount) {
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
          if (following) registration = created.value.account;
        }
        if (
          following &&
          (!registration || registration.accountId !== accountId || !canRetryGmail(registration))
        ) {
          setActionError(t(msg("Could not verify the Gmail account. Refresh and try again.")));
          await refreshAccounts();
          return;
        }
        setIncludeInbox(false);
        // Preserve the pending registration across declines and start failures.
        if (automatic) setSelectedAccountId(accountId);
        const started = await beginAuthorization({
          environmentId,
          input: automatic
            ? {
                accountId,
                callback: calendar ? "calendar_desktop" : "gmail_desktop",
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
            automatic && !calendar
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
        const attempt: GoogleAttempt = {
          accountId,
          calendar,
          previous: renewal?.gmailGrantRevision,
          ...(following && registration
            ? {
                inbox: {
                  credentialScopeKey: registration.credentialScopeKey,
                  expectedGmailGrantRevision: started.value.expectedGmailGrantRevision,
                  requestId: newExodusRequestId(),
                },
              }
            : {}),
        };
        if (automatic) {
          const url = googleConnectorDesktopUrl(
            started.value.authorizationUrl,
            started.value.state,
            connector.scope,
          );
          if (url) {
            setHandoff({ accountId, url });
            await openConsent(url, popup);
          } else {
            setActionError(
              t(msg("The host returned an invalid Google sign-in link. Refresh and try again.")),
            );
          }
          await refreshAccounts(url ? attempt : undefined);
          return;
        }
        setPending({ attempt, url: started.value.authorizationUrl, state: started.value.state });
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
          input: { accountId: pending.attempt.accountId, code: code.trim(), state: pending.state },
        });
        const failed = commandFailure(completed);
        if (failed !== null || completed._tag === "Failure") {
          setActionError(failed ?? t(msg("Sign-in could not be completed.")));
          return;
        }
        setPending(null);
        setSelectedAccountId(null);
        if (pending.attempt.inbox) {
          if (
            completed.value.account.accountId !== pending.attempt.accountId ||
            !canFollowInbox(completed.value.account, pending.attempt.inbox)
          ) {
            setActionError(t(msg("Could not verify the Gmail account. Refresh and try again.")));
            await refreshAccounts();
            return;
          }
          await refreshAccounts(pending.attempt);
          return;
        }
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
        if (selectedAccountId === accountId) setSelectedAccountId(null);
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

  function toggle(kind: NonNullable<typeof connectorKind>, renew?: ExternalAccountPublic) {
    setIncludeInbox(false);
    setSelectedAccountId(renew?.accountId ?? null);
    setConnectorKind(renew ? kind : kind === connectorKind ? null : kind);
    setAdvancedOpen(!!renew && !desktopClientFor(kind)?.configured);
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
                  ? gmailHost?.waitingFor
                    ? t(msg("Waiting for Google sign-in…"))
                    : accountList.status === "ready" &&
                        !desktopClientFor(item.connectorKind)?.configured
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
              <GoogleCollectionHint
                gmail={gmail}
                scopeLabel={connector.scopeLabel}
                renewal={renewal}
                catalog={environmentId === null ? null : catalog}
                mailRegistered={mailRegistered}
                follow={
                  gmail && inboxReady && !renewal && !waitingAny && !pending
                    ? {
                        checked: includeInbox,
                        disabled: busy || savingInbox,
                        onChange: setIncludeInbox,
                      }
                    : null
                }
              />
              <p role="status" data-slot="external-account-signin">
                {accountList.status === "loading" ? (
                  <T>Loading…</T>
                ) : accountList.status === "error" ? (
                  <T>External accounts could not be loaded.</T>
                ) : (
                  <GoogleConnectorHint
                    gmail={gmail}
                    signIn={signIn}
                    desktop={!!desktopClient}
                    renewing={waitingForRenewal}
                    waiting={!!waiting}
                    manualRedirect={!!redirectUri.trim()}
                  />
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                {waiting ? (
                  localCallback &&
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
                    {selectedAccountId !== null && !pending && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => toggle(item.connectorKind)}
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
                      {gmail && needsSetup && !advancedOpen ? (
                        <T>Configure Gmail</T>
                      ) : (
                        <T>Advanced settings</T>
                      )}
                    </Button>
                  </>
                )}
              </div>
              <RevealDisclosure open={advancedOpen && !waiting}>
                <GoogleConnectorFields
                  gmail={gmail}
                  desktop={!!desktopClient}
                  scopeLabel={connector.scopeLabel}
                  locked={selectedAccountId !== null}
                  subject={subject}
                  setSubject={setSubject}
                  clientId={clientId}
                  setClientId={setClientId}
                  redirectUri={redirectUri}
                  setRedirectUri={setRedirectUri}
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
              busy={busy || savingInbox}
              inboxAction={inboxAction(account)}
              onFollowInbox={() => void followInbox(account)}
              onTest={() => void onTest(account.accountId)}
              onRevoke={() => void onRevoke(account.accountId)}
              onRenew={() =>
                toggle(
                  account.connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND
                    ? CALENDAR_GOOGLE_CONNECTOR_KIND
                    : GMAIL_CONNECTOR_KIND,
                  account,
                )
              }
              renewDisabled={pending !== null || waitingAny}
            />
          ))}
        </ul>
      )}
    </FormSection>
  );
}
