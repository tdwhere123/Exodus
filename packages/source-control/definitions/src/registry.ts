import * as AzureDevOps from "@exodus/source-control-azure-devops/shared/definition";
import * as Bitbucket from "@exodus/source-control-bitbucket/shared/definition";
import { makeSourceControlDefinitionRegistry } from "@exodus/source-control-core/shared/definition";
import * as Forgejo from "@exodus/source-control-forgejo/shared/definition";
import * as GitHub from "@exodus/source-control-github/shared/definition";
import * as GitLab from "@exodus/source-control-gitlab/shared/definition";

/**
 * GitHub comes first as the client default for unknown hosts. Azure DevOps claims URLs first:
 * GitHub and Forgejo accept similar routes on overlapping hostnames.
 */
export const builtInSourceControlDefinitions = makeSourceControlDefinitionRegistry(
  [
    GitHub.definition,
    GitLab.definition,
    Forgejo.definition,
    Bitbucket.definition,
    AzureDevOps.definition,
  ],
  {
    claimChangeRequestUrlsFirst: [AzureDevOps.definition.kind],
    recognizeRemotesIn: [
      Forgejo.definition.kind,
      GitHub.definition.kind,
      GitLab.definition.kind,
      AzureDevOps.definition.kind,
      Bitbucket.definition.kind,
    ],
  },
);
