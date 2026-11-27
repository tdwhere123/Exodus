import { SecretProviderKind } from "@exodus/contracts/host";
import {
  ONE_PASSWORD_PROVIDER_KIND,
  makeOnePasswordSecretProviderConfig,
  onePasswordAccountSchema,
  onePasswordSecretProviderDefinition,
  readOnePasswordSecretProviderAccount,
} from "@exodus/secret-provider-definitions/onepassword";
import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  BUILT_IN_SECRET_PROVIDER_DRIVER_LIST,
  secretProviderDefinitions,
} from "../../../src/composition/drivers/secretProviderDefinitions.ts";

const decodeOnePasswordAccount = Schema.decodeUnknownSync(onePasswordAccountSchema);

it("runs a driver for every secret provider the server and clients read, in their order", () => {
  expect(BUILT_IN_SECRET_PROVIDER_DRIVER_LIST.map((driver) => driver.definition)).toEqual(
    secretProviderDefinitions.definitions,
  );
  expect(secretProviderDefinitions.find(ONE_PASSWORD_PROVIDER_KIND)).toBe(
    onePasswordSecretProviderDefinition,
  );
});

it("builds and reads browser-safe 1Password configs without pulling server driver modules", () => {
  const account = decodeOnePasswordAccount("my.1password.com");
  const config = makeOnePasswordSecretProviderConfig("Personal", account);

  expect(config).toEqual({
    kind: ONE_PASSWORD_PROVIDER_KIND,
    label: "Personal",
    config: { account: "my.1password.com" },
  });
  expect(readOnePasswordSecretProviderAccount(config)).toBe(account);
  expect(
    readOnePasswordSecretProviderAccount({
      kind: SecretProviderKind.make("vault"),
      label: "Vault",
      config: { account: "my.1password.com" },
    }),
  ).toBeNull();
  expect(
    readOnePasswordSecretProviderAccount({
      kind: SecretProviderKind.make(ONE_PASSWORD_PROVIDER_KIND),
      label: "Invalid",
      config: { account: "--flag" },
    }),
  ).toBeNull();
});
