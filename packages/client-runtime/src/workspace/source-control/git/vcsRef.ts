import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { VcsRef as ContractVcsRef } from "@exodus/contracts/workspace";

export interface VcsRefTarget {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly query?: string | null;
}

export type VcsRef = ContractVcsRef;
