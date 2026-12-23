import { getPlatformBridge } from "../platform/platformBridge";
export function isLocalEnvironmentDisabled(): boolean {
  return getPlatformBridge().getLocalEnvironmentEnabled() === false;
}
