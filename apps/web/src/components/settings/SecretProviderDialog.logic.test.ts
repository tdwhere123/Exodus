import { SecretProviderId } from "@exodus/contracts/access";
import { SecretProviderKind } from "@exodus/contracts/host";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

import {
  classifySecretProvider,
  draftFromSecretProvider,
  secretProviderFromDraft,
} from "./SecretProviderDialog.logic";

describe("classifySecretProvider and draftFromSecretProvider", () => {
  it("recognizes valid 1Password configs and treats malformed or unknown providers as unsupported", () => {
    const valid = {
      kind: SecretProviderKind.make("one_password"),
      label: "Personal",
      config: { account: "my.1password.com" },
    };
    expect(classifySecretProvider(valid)).toEqual({
      kind: "one_password",
      account: "my.1password.com",
    });
    expect(draftFromSecretProvider(valid)).toEqual({
      name: "Personal",
      account: "my.1password.com",
    });

    const malformed = {
      kind: SecretProviderKind.make("one_password"),
      label: "Broken",
      config: { account: "--flag" },
    };
    expect(classifySecretProvider(malformed)).toEqual({ kind: "unsupported" });
    expect(draftFromSecretProvider(malformed)).toEqual({ name: "Broken", account: "" });

    const unknown = {
      kind: SecretProviderKind.make("vault"),
      label: "Company Vault",
      config: { address: "https://vault.example.test" },
    };
    expect(classifySecretProvider(unknown)).toEqual({ kind: "unsupported" });
    expect(draftFromSecretProvider(unknown)).toEqual({ name: "Company Vault", account: "" });
  });
});

describe("secretProviderFromDraft", () => {
  it("adds a provider keyed by its name and reports every field that blocks it", () => {
    expect(
      secretProviderFromDraft({ name: "  1Password!  ", account: "my.1password.com" }, new Set(), {
        mode: "add",
      }),
    ).toEqual(
      Result.succeed({
        id: "1password",
        config: {
          kind: "one_password",
          label: "1Password!",
          config: { account: "my.1password.com" },
        },
      }),
    );

    const blocked = secretProviderFromDraft(
      { name: "1Password", account: "--help" },
      new Set(["1password"]),
      { mode: "add" },
    );
    expect(Result.isFailure(blocked) && Object.keys(blocked.failure).toSorted()).toEqual([
      "account",
      "name",
    ]);
  });

  it("keeps the id when an edit renames the provider", () => {
    const id = SecretProviderId.make("personal");
    const result = secretProviderFromDraft(
      { name: "Personal (team)", account: "team.1password.com" },
      new Set(["personal"]),
      { mode: "edit", id },
    );
    expect(Result.isSuccess(result) && result.success).toEqual({
      id,
      config: {
        kind: "one_password",
        label: "Personal (team)",
        config: { account: "team.1password.com" },
      },
    });
  });
});
