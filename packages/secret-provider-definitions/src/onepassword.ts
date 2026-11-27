import type { SecretProviderConfig } from "@exodus/contracts/host";
import * as OnePassword from "@exodus/secret-provider-onepassword/shared/definition";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export type OnePasswordAccount = OnePassword.OnePasswordAccount;

export const ONE_PASSWORD_PROVIDER_KIND = OnePassword.ONE_PASSWORD_PROVIDER_KIND;
export const onePasswordSecretProviderDefinition = OnePassword.definition;
export const onePasswordAccountSchema = OnePassword.OnePasswordAccount;
export const ONE_PASSWORD_ACCOUNT_HOST_PLACEHOLDER = "my.1password.com";
export const ONE_PASSWORD_INVALID_REFERENCE_MESSAGE =
  OnePassword.definition.invalidReferenceMessage;
export const ONE_PASSWORD_REFERENCE_PLACEHOLDER = OnePassword.definition.referencePlaceholder;

const decodeOnePasswordConfig = Schema.decodeUnknownOption(
  OnePassword.OnePasswordSecretProviderConfig,
);

export function readOnePasswordSecretProviderAccount(
  provider: SecretProviderConfig,
): OnePasswordAccount | null {
  if (provider.kind !== OnePassword.definition.kind) return null;
  const decoded = decodeOnePasswordConfig(provider.config);
  return Option.isSome(decoded) ? decoded.value.account : null;
}

export function makeOnePasswordSecretProviderConfig(
  label: string,
  account: OnePasswordAccount,
): SecretProviderConfig {
  return {
    kind: OnePassword.definition.kind,
    label,
    config: { account },
  };
}
