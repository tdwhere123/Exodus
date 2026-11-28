import { makeSecretProviderDefinitionRegistry } from "@exodus/secret-provider-core/shared/definition";

import { onePasswordSecretProviderDefinition } from "./onepassword.ts";

export const builtInSecretProviderDefinitions = makeSecretProviderDefinitionRegistry([
  onePasswordSecretProviderDefinition,
]);
