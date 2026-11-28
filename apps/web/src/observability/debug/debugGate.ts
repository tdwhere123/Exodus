export interface ExodusDebugGateEnv {
  readonly DEV?: boolean;
  readonly VITE_EXODUS_DEBUG_BAR?: string | undefined;
}

export function resolveExodusDebugBarEnabled(env: ExodusDebugGateEnv): boolean {
  return env.DEV === true || env.VITE_EXODUS_DEBUG_BAR === "1";
}

export function isExodusDebugBarEnabled(): boolean {
  return resolveExodusDebugBarEnabled(import.meta.env);
}
