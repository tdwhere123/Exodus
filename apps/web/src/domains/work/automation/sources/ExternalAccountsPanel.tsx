import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { configuredSecretSources } from "@exodus/client-runtime/access";
import {
  GMAIL_OBSERVATION_SOURCE_KIND,
  IMAP_CONNECTOR_KIND,
  type ExternalAccountImapCreateRequest,
  type ExternalAccountPublic,
} from "@exodus/contracts/observation";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { useObservationSourceCatalog } from "~/domains/environment/observation/observationQueries";
import {
  beginExternalAccountAuthorization,
  completeExternalAccountAuthorization,
  createExternalAccount,
  listExternalAccounts,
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
  externalSignInState,
  makeExternalAccountId,
  type ExternalConnectorKind,
} from "./externalAccountModel";
import { catalogCollectsCalendarOrMail } from "./subscriptionSourceConfig";
import { IntegrationGrid, IntegrationItem } from "~/ui/form/IntegrationGrid";
import { ServiceMark } from "~/ui/brand/ServiceMark";
import { Envelope } from "~/ui/icons";
import { ExternalCollectionStatus } from "./ExternalCollectionStatus";
import { ImapAccountForm } from "./ImapAccountForm";

const nullConfig = Atom.make(null);

type ExternalAccountList =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly accounts: readonly ExternalAccountPublic[] };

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

export { SubscriptionSourceFields } from "./SubscriptionSourceFields";
export { emptySubscriptionSourceDraft } from "./subscriptionSourceConfig";

export function ExternalAccountsSettingsGate() {
  const registry = useContext(RegistryContext);
  if (registry == null) {
    return (
      <p role="status">
        <T>Connect to a workspace host to manage external accounts.</T>
      </p>
    );
  }
  return <ExternalAccountsPanel />;
}

function ExternalAccountsPanel() {
  const environmentId = usePrimaryEnvironmentId();
  return <ExternalAccountsForHost key={environmentId ?? "unbound"} environmentId={environmentId} />;
}

function ExternalAccountsForHost({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const t = useMessages();
  const observation = useExodusObservationProjection(environmentId);
  const catalog = useObservationSourceCatalog(environmentId !== null);
  const serverConfig = useAtomValue(
    environmentId === null ? nullConfig : serverEnvironment.configValueAtom(environmentId),
  );
  const secretSources =
    serverConfig === null ? [] : configuredSecretSources(serverConfig.settings.secretProviders, t);
  const listAccounts = useAtomCommand(listExternalAccounts, {
    label: "external-account-list",
    reportFailure: false,
    reportDefect: false,
  });
  const createAccount = useAtomCommand(createExternalAccount, { reportFailure: false });
  const revokeAccount = useAtomCommand(revokeExternalAccount, { reportFailure: false });
  const beginAuthorization = useAtomCommand(beginExternalAccountAuthorization, {
    reportFailure: false,
  });
  const completeAuthorization = useAtomCommand(completeExternalAccountAuthorization, {
    reportFailure: false,
  });
  const testConnection = useAtomCommand(testExternalAccountConnection, { reportFailure: false });

  const [accountList, setAccountList] = useState<ExternalAccountList>({ status: "loading" });
  const accounts = accountList.status === "ready" ? accountList.accounts : [];
  const listRequest = useRef<AbortController | null>(null);
  const listMounted = useRef(false);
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
  const [pending, setPending] = useState<{ url: string; state: string; accountId: string } | null>(
    null,
  );
  const [code, setCode] = useState("");

  const signIn = externalSignInState({ clientId, redirectUri });
  const connector =
    EXTERNAL_ACCOUNT_CONNECTORS.find((item) => item.connectorKind === connectorKind) ??
    EXTERNAL_ACCOUNT_CONNECTORS[0];
  const accountsRegistered = catalogCollectsCalendarOrMail(catalog.sources);
  const mailRegistered =
    catalog.sources?.some((entry) => entry.kind === GMAIL_OBSERVATION_SOURCE_KIND) === true;

  async function refreshAccounts() {
    if (environmentId === null || !listMounted.current) return;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setAccountList({ status: "loading" });
    return withUiCleanup(
      async () => {
        const result = await listAccounts(
          { environmentId, input: {} },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setAccountList(
          result._tag === "Success"
            ? { status: "ready", accounts: result.value.accounts }
            : { status: "error" },
        );
      },
      () => {
        if (listRequest.current === controller) listRequest.current = null;
      },
    );
  }

  const refreshOnMount = useEffectEvent(refreshAccounts);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads a host account list and cancels ownership on unmount
  useEffect(() => {
    listMounted.current = true;
    void refreshOnMount();
    return () => {
      listMounted.current = false;
      listRequest.current?.abort();
      listRequest.current = null;
    };
  }, []);

  async function beginSignIn() {
    if (environmentId === null || signIn !== "ready") return;
    setBusy(true);
    setActionError(null);
    setActionNote(null);
    return withUiCleanup(
      async () => {
        const accountId = makeExternalAccountId(connector.connectorKind);
        const label = subject.trim() || connector.scopeLabel;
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
        const createFailed = commandFailure(created);
        if (createFailed !== null || created._tag === "Failure") {
          setActionError(createFailed ?? t(msg("The account could not be created.")));
          return;
        }
        const started = await beginAuthorization({
          environmentId,
          input: {
            accountId,
            authorizeUrl: GOOGLE_AUTHORIZE_URL,
            tokenUrl: GOOGLE_TOKEN_URL,
            clientId: clientId.trim(),
            redirectUri: redirectUri.trim(),
            scopes: [connector.scope],
          },
        });
        const startFailed = commandFailure(started);
        if (startFailed !== null || started._tag === "Failure") {
          setActionError(startFailed ?? t(msg("Sign-in could not be started.")));
          await refreshAccounts();
          return;
        }
        setPending({ accountId, url: started.value.authorizationUrl, state: started.value.state });
        setCode("");
        await refreshAccounts();
      },
      () => {
        setBusy(false);
      },
    );
  }

  async function finishSignIn() {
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
        setCode("");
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
  function toggle(kind: NonNullable<typeof connectorKind>) {
    setConnectorKind(kind === connectorKind ? null : kind);
    setAdvancedOpen(false);
    setActionError(null);
    setActionNote(null);
    setSubject("");
  }

  return (
    <FormSection
      title={<T>External accounts</T>}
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
                  ? t(msg("Follow mail by sender or label"))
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
              <FormRow label={<T>Read-only scope</T>} description={connector.scopeLabel} />
              <p>
                <T>
                  Calendar and mail accounts are separate from the Google profile in Personal
                  Center. Calendar and mailbox collection is read-only.
                </T>
              </p>
              <p role="status" data-slot="external-account-signin">
                {signIn === "unavailable" ? (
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
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={
                    busy || pending !== null || signIn !== "ready" || environmentId === null
                  }
                  onClick={() => void beginSignIn()}
                >
                  <T>Begin sign-in</T>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((open) => !open)}
                >
                  <T>Advanced settings</T>
                </Button>
              </div>
              <RevealDisclosure open={advancedOpen}>
                <FormRow
                  label={<T>Client ID</T>}
                  htmlFor="external-account-client-id"
                  description={
                    <T>Bring your own OAuth client ID. It is not a hosted Exodus client.</T>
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
                      value={subject}
                      onValueChange={setSubject}
                    />
                  }
                />
              </RevealDisclosure>

              {pending ? (
                <div data-slot="external-account-authorization">
                  <p className="wrap-anywhere">
                    <T>
                      Open this sign-in URL, then paste the returned code. The token is not shown
                      here.
                    </T>
                  </p>
                  <p className="wrap-anywhere">{pending.url}</p>
                  <FormRow
                    label={<T>Authorization code</T>}
                    htmlFor="external-account-code"
                    control={
                      <Input
                        id="external-account-code"
                        size="sm"
                        value={code}
                        onValueChange={setCode}
                        autoComplete="off"
                      />
                    }
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy || code.trim().length === 0}
                    onClick={() => void finishSignIn()}
                  >
                    <T>Complete sign-in</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setPending(null);
                      setCode("");
                      setActionError(null);
                    }}
                  >
                    <T>Cancel</T>
                  </Button>
                </div>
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
            />
          ))}
        </ul>
      )}
    </FormSection>
  );
}

export function AccountRow({
  account,
  subscriptions,
  busy,
  onTest,
  onRevoke,
}: {
  readonly account: ExternalAccountPublic;
  readonly subscriptions: readonly ObservationSubscription[];
  readonly busy: boolean;
  readonly onTest: () => void;
  readonly onRevoke: () => void;
}) {
  const imap = account.connectorKind === IMAP_CONNECTOR_KIND;
  const linked = subscriptions.filter(
    (subscription) => subscription.credentialScopeKey === account.credentialScopeKey,
  );
  return (
    <li data-slot="external-account-row" data-status={account.status}>
      <p>
        <T>Account</T> {account.subject} · {imap ? "IMAP" : account.connectorKind}
        {" · "}
        {imap && account.status === "active" ? <T>Registered</T> : account.status}
      </p>
      <p>
        <T>Scopes</T> {account.scopes.join(", ")}
      </p>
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
      <div className="flex gap-2">
        {imap ? null : (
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
