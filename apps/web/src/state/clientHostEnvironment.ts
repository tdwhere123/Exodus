import type { ConnectionTarget } from "@exodus/client-runtime/host/connection";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { isLoopbackHostname } from "../environments/primary/target";

export function isClientHostEnvironment(
  environmentId: EnvironmentId,
  hostEnvironmentId: string | null,
  target: ConnectionTarget | null,
  isDesktopRenderer: boolean,
): boolean {
  if (isDesktopRenderer && environmentId === hostEnvironmentId) return true;
  if (target?._tag !== "PrimaryConnectionTarget") return false;
  if (isDesktopRenderer) return true;
  try {
    return isLoopbackHostname(new URL(target.httpBaseUrl).hostname);
  } catch {
    return false;
  }
}
