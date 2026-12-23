import { useAtomValue } from "@effect/atom-react";
import { T } from "gt-react";

import { environmentCatalog } from "~/connection/catalog";

/** Shown in the top bar while the device reports no network; gone once the network is back. */
export function OfflineNotice() {
  const networkStatus = useAtomValue(environmentCatalog.networkStatusValueAtom);
  if (networkStatus !== "offline") return null;
  return (
    <span data-ex-offline-notice="" data-testid="shell-offline-notice" role="status">
      <span data-ex-offline-dot="" aria-hidden="true" />
      <T>Offline</T>
    </span>
  );
}
