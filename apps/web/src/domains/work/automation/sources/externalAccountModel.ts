import { randomUUID } from "~/host/identity/clientIds";
import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  type ExternalAccountPublic,
} from "@exodus/contracts/observation";

export { CALENDAR_GOOGLE_READONLY_SCOPE as GOOGLE_CALENDAR_READONLY_SCOPE };
export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export const EXTERNAL_ACCOUNT_CONNECTORS = [
  {
    connectorKind: GMAIL_CONNECTOR_KIND,
    scope: GMAIL_READONLY_SCOPE,
    scopeLabel: "gmail.readonly",
  },
  {
    connectorKind: CALENDAR_GOOGLE_CONNECTOR_KIND,
    scope: CALENDAR_GOOGLE_READONLY_SCOPE,
    scopeLabel: "calendar.readonly",
  },
] as const;

export type ExternalConnectorKind = (typeof EXTERNAL_ACCOUNT_CONNECTORS)[number]["connectorKind"];

export type ExternalSignInState =
  | "unavailable"
  | "needs-redirect"
  | "invalid-desktop-client"
  | "desktop"
  | "ready";

/** The Host advertises each connector independently. An explicit redirect always uses manual setup. */
export function externalSignInState(input: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly desktopClient?: { readonly configured: boolean } | undefined;
}): ExternalSignInState {
  if (input.desktopClient && !input.redirectUri.trim()) {
    const id = input.clientId.trim();
    if (!id) return input.desktopClient.configured ? "desktop" : "unavailable";
    return id.length <= 256 && /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(id)
      ? "desktop"
      : "invalid-desktop-client";
  }
  if (input.clientId.trim().length === 0) return "unavailable";
  let url: URL;
  try {
    url = new URL(input.redirectUri.trim());
  } catch {
    return "needs-redirect";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "needs-redirect";
  if (url.username !== "" || url.password !== "") return "needs-redirect";
  return "ready";
}

export function makeExternalAccountId(connectorKind: string): string {
  const prefix = connectorKind.replace(/[^a-z0-9-]/g, "").slice(0, 24) || "account";
  const suffix = randomUUID().replace(/-/g, "").slice(0, 12);
  return `${prefix}.${suffix}`;
}

/** The host creates the PKCE state. Only open its single-use Google consent flow in this browser. */
export function googleConnectorDesktopUrl(
  authorizationUrl: string,
  state: string,
  expectedScope: typeof GMAIL_READONLY_SCOPE | typeof CALENDAR_GOOGLE_READONLY_SCOPE,
): string | undefined {
  if (!state || !URL.canParse(authorizationUrl)) return;
  const url = new URL(authorizationUrl);
  if (
    url.origin + url.pathname !== GOOGLE_AUTHORIZE_URL ||
    url.username ||
    url.password ||
    url.hash
  )
    return;
  const single = (key: string) =>
    url.searchParams.getAll(key).length === 1 ? url.searchParams.get(key) : null;
  const redirect = single("redirect_uri");
  if (
    !redirect ||
    !URL.canParse(redirect) ||
    single("state") !== state ||
    single("scope") !== expectedScope ||
    single("response_type") !== "code" ||
    !single("code_challenge") ||
    single("code_challenge_method") !== "S256"
  )
    return;
  const callback = new URL(redirect);
  if (!callback.port || redirect !== `http://127.0.0.1:${callback.port}/callback`) return;
  return url.href;
}

/** Only retry empty, unverified registrations. A linked mailbox must use same-mailbox renewal. */
export function canRetryGmail(account: ExternalAccountPublic) {
  return (
    account.connectorKind === GMAIL_CONNECTOR_KIND &&
    account.status === "pending" &&
    account.gmailGrantRevision === undefined &&
    !account.collections?.length &&
    account.scopes.length === 1 &&
    account.scopes[0] === GMAIL_READONLY_SCOPE
  );
}

export function canRetryCalendar(account: ExternalAccountPublic) {
  return (
    account.connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND &&
    account.status === "pending" &&
    !account.collections?.length &&
    account.scopes.length === 1 &&
    account.scopes[0] === CALENDAR_GOOGLE_READONLY_SCOPE
  );
}

export interface GoogleAttempt {
  readonly calendar: boolean;
  readonly accountId: string;
  readonly previous: number | null | undefined;
}

export type GmailOutcome = "connected" | "renewed" | "unchanged" | "failed";

// An active account can retain its previous grant after the user declines a renewal.
export function gmailAttemptOutcome(
  previous: GoogleAttempt["previous"],
  account: Pick<ExternalAccountPublic, "status" | "gmailGrantRevision"> | undefined,
): GmailOutcome {
  const active = account?.status === "active" && account.gmailGrantRevision != null;
  if (previous === undefined) return active ? "connected" : "failed";
  return active && account.gmailGrantRevision !== previous ? "renewed" : "unchanged";
}
