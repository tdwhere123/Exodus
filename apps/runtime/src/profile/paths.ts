import path from "node:path";

/**
 * On-disk layout under a Profile root.
 * Secrets live under credentials/ (file vault, mode 0600) — never in business DB.
 */
export const PROFILE_LAYOUT = {
  dataVersion: "data-version.json",
  writeLock: "runtime.write.lock",
  globalStop: "global-stop.json",
  /** Provider/endpoint metadata only (no API keys). */
  providersConfig: "providers.json",
  /** Directory for secret vault files (mode 0600). */
  credentialsDir: "credentials",
  /** Single vault file holding provider secrets. */
  credentialsVault: "credentials/vault.json",
  /** Local API auth token for Desktop/runtime loopback channel (mode 0600). */
  localAuthToken: "local-auth.json",
  bizDb: "biz.sqlite",
  /** Pi durable sqlite — sole writer via openPiHost (007/052). */
  piDb: "pi.sqlite",
} as const;

export function profilePaths(profileDir: string) {
  const root = path.resolve(profileDir);
  return {
    root,
    dataVersion: path.join(root, PROFILE_LAYOUT.dataVersion),
    writeLock: path.join(root, PROFILE_LAYOUT.writeLock),
    globalStop: path.join(root, PROFILE_LAYOUT.globalStop),
    providersConfig: path.join(root, PROFILE_LAYOUT.providersConfig),
    credentialsDir: path.join(root, PROFILE_LAYOUT.credentialsDir),
    credentialsVault: path.join(root, PROFILE_LAYOUT.credentialsVault),
    localAuthToken: path.join(root, PROFILE_LAYOUT.localAuthToken),
    bizDb: path.join(root, PROFILE_LAYOUT.bizDb),
    piDb: path.join(root, PROFILE_LAYOUT.piDb),
  };
}
