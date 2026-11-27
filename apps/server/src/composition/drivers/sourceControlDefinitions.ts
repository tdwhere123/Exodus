import * as AzureDevOpsDriver from "@exodus/source-control-azure-devops/server/driver";
import * as BitbucketDriver from "@exodus/source-control-bitbucket/server/driver";
import * as ForgejoDriver from "@exodus/source-control-forgejo/server/driver";
import * as GitHubDriver from "@exodus/source-control-github/server/driver";
import * as GitLabDriver from "@exodus/source-control-gitlab/server/driver";

export {
  changeRequestsClosedBy,
  isChangeRequestCloseCommand,
  sourceControlDefinitions,
} from "../../workspace/source-control/forge/sourceControlDefinitions.ts";

function assertUniqueSourceControlDrivers<T extends { readonly kind: string }>(
  drivers: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const seen = new Set<string>();
  for (const driver of drivers) {
    if (seen.has(driver.kind)) {
      throw new Error(`Source control driver '${driver.kind}' is registered more than once.`);
    }
    seen.add(driver.kind);
  }
  return drivers;
}

/** In the shared registry's order, which is the order hosts are listed and probed in. */
export const BUILT_IN_SOURCE_CONTROL_DRIVER_LIST = assertUniqueSourceControlDrivers([
  GitHubDriver.driver,
  GitLabDriver.driver,
  ForgejoDriver.driver,
  BitbucketDriver.driver,
  AzureDevOpsDriver.driver,
]);
