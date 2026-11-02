import { ensureLocalAuth, type LocalAuthDoc, type LocalAuthResult } from "./token.js";

export type AuthChannelInfo = {
  /** Absolute path to local-auth.json (mode 0600). Desktop main may read; Renderer must not. */
  tokenPath: string;
  /** Token value — keep in Runtime / Desktop main only. Never send to Renderer. */
  token: string;
  createdAt: string;
  rotatedAt: string;
};

/**
 * Cold-start secure channel: after profile lock + stop checks, mint/load loopback token.
 * Desktop main reads the file; do not expose via preload.
 */
export function openAuthChannel(tokenPath: string): LocalAuthResult<AuthChannelInfo> {
  const ensured = ensureLocalAuth(tokenPath);
  if (!ensured.ok) return ensured;
  const doc: LocalAuthDoc = ensured.value;
  return {
    ok: true,
    value: {
      tokenPath,
      token: doc.token,
      createdAt: doc.createdAt,
      rotatedAt: doc.rotatedAt,
    },
  };
}
