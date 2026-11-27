import type { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type * as Stream from "effect/Stream";
import type { ManagedServerProvider } from "@exodus/provider-core/server/snapshot";

export type ProviderSnapshotSource = {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly getSnapshot: ManagedServerProvider["getSnapshot"];
  readonly refresh: ManagedServerProvider["refresh"];
  readonly streamChanges: Stream.Stream<ServerProvider>;
};
