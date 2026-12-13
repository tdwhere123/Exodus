import { randomUUID } from "~/host/identity/clientIds";
import { GMAIL_CONNECTOR_KIND, GMAIL_READONLY_SCOPE } from "@exodus/contracts/observation";

export const GOOGLE_CALENDAR_READONLY_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

export const EXTERNAL_ACCOUNT_CONNECTORS = [
  {
    connectorKind: "google-calendar",
    scope: GOOGLE_CALENDAR_READONLY_SCOPE,
    scopeLabel: "calendar.readonly",
  },
  {
    connectorKind: GMAIL_CONNECTOR_KIND,
    scope: GMAIL_READONLY_SCOPE,
    scopeLabel: "gmail.readonly",
  },
] as const;

export type ExternalConnectorKind = (typeof EXTERNAL_ACCOUNT_CONNECTORS)[number]["connectorKind"];

export type ExternalSignInState = "unavailable" | "needs-redirect" | "ready";

/** No hosted OAuth client exists. Sign-in stays unavailable until advanced settings supply one. */
export function externalSignInState(input: {
  readonly clientId: string;
  readonly redirectUri: string;
}): ExternalSignInState {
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
