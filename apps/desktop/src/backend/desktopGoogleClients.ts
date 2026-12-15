// Only these public app identifiers may be compiled into the main process or
// added to WSLENV. Never forward a prefix, a client JSON file or a secret.
const clients = [
  ["EXODUS_GOOGLE_OAUTH_CLIENT_ID", "EXODUS_BUILD_GOOGLE_OAUTH_CLIENT_ID"],
  ["EXODUS_GMAIL_OAUTH_CLIENT_ID", "EXODUS_BUILD_GMAIL_OAUTH_CLIENT_ID"],
  ["EXODUS_CALENDAR_OAUTH_CLIENT_ID", "EXODUS_BUILD_CALENDAR_OAUTH_CLIENT_ID"],
] as const;

type ClientIds = Partial<Record<(typeof clients)[number][0], string>>;
declare const __EXODUS_DESKTOP_GOOGLE_CLIENTS__: ClientIds;

const isClientId = (value: string) =>
  value.length <= 256 && /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(value);

export function buildGoogleClients(env: NodeJS.ProcessEnv): ClientIds {
  const ids: ClientIds = {};
  for (const [name, buildName] of clients) {
    const value = env[buildName]?.trim();
    if (!value) continue;
    if (!isClientId(value)) throw new Error(`Invalid public Desktop OAuth client ID: ${buildName}`);
    ids[name] = value;
  }
  return ids;
}

export function desktopGoogleClients(
  env: NodeJS.ProcessEnv,
  packaged: ClientIds = typeof __EXODUS_DESKTOP_GOOGLE_CLIENTS__ === "undefined"
    ? {}
    : __EXODUS_DESKTOP_GOOGLE_CLIENTS__,
): ClientIds {
  const ids: ClientIds = {};
  for (const [name] of clients) {
    // An explicit invalid override must never silently select the distributor's client.
    const value = (env[name] ?? packaged[name])?.trim();
    if (value && isClientId(value)) ids[name] = value;
  }
  return ids;
}
