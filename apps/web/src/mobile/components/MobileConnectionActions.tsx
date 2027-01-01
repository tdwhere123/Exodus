import { useGT } from "gt-react";
import { Button } from "~/ui/primitives/button";
import type { MobileHostConnectionState } from "../mobileState";

/** Existing reconnect and saved-host routing only; no pairing or workspace authority is implied. */
export function MobileConnectionActions({
  hostState,
  onRetry,
  onOpenConnections,
  canSwitchHost,
}: {
  readonly hostState: MobileHostConnectionState;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenConnections?: (() => void) | undefined;
  readonly canSwitchHost: boolean;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap gap-2">
      {hostState === "offline" && onRetry ? (
        <Button variant="outline" onClick={onRetry}>
          {gt("Reconnect")}
        </Button>
      ) : null}
      {onOpenConnections ? (
        <Button variant="outline" onClick={onOpenConnections}>
          {canSwitchHost ? gt("Switch host") : gt("Devices & connection")}
        </Button>
      ) : null}
    </div>
  );
}
