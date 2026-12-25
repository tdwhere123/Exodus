import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useContext } from "react";
import { environmentCatalog } from "~/connection/catalog";
import { useEnvironment } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";

export function useActivityConnection(environmentId: EnvironmentId | null) {
  const registry = useContext(RegistryContext);
  const phase = useEnvironment(environmentId)?.connection.phase;
  const retry = useAtomCommand(environmentCatalog.retryNow);
  if (!environmentId)
    return {
      status: "unbound" as const,
      recover: () => registry.refresh(environmentCatalog.catalogAtom),
    };
  if (phase === "offline" || phase === "reconnecting" || phase === "error")
    return { status: "offline" as const, recover: () => void retry(environmentId) };
  return null;
}
