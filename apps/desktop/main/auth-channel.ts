import { readFileSync, existsSync } from "node:fs";

export type DesktopAuthChannel = {
  token: string;
  tokenPath: string;
  createdAt: string;
  rotatedAt: string;
};

/**
 * Desktop main-process only: read Runtime local-auth channel file.
 * Never bridge the token (or any secret) into preload/Renderer.
 */
export function readRuntimeAuthChannel(tokenPath: string): DesktopAuthChannel | null {
  if (!existsSync(tokenPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(tokenPath, "utf8")) as {
      version?: number;
      token?: string;
      createdAt?: string;
      rotatedAt?: string;
    };
    if (
      parsed.version !== 1 ||
      typeof parsed.token !== "string" ||
      parsed.token.length < 32 ||
      typeof parsed.createdAt !== "string" ||
      typeof parsed.rotatedAt !== "string"
    ) {
      return null;
    }
    return {
      token: parsed.token,
      tokenPath,
      createdAt: parsed.createdAt,
      rotatedAt: parsed.rotatedAt,
    };
  } catch {
    return null;
  }
}
