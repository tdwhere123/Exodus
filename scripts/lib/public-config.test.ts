// @effect-diagnostics nodeBuiltinImport:off - Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("does not read repository .env files by default", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "EXODUS_CLERK_PUBLISHABLE_KEY=pk_root\nEXODUS_CLERK_JWT_TEMPLATE=template_root\nEXODUS_CLERK_CLI_OAUTH_CLIENT_ID=oauth_root\nEXODUS_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "EXODUS_CLERK_PUBLISHABLE_KEY=pk_local\nEXODUS_CLERK_JWT_TEMPLATE=template_local\nEXODUS_CLERK_CLI_OAUTH_CLIENT_ID=oauth_local\nEXODUS_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot }).EXODUS_RELAY_URL).toBeUndefined();
    expect(
      loadRepoEnv({
        baseEnv: {
          EXODUS_CLERK_PUBLISHABLE_KEY: "pk_ci",
          EXODUS_CLERK_JWT_TEMPLATE: "template_ci",
          EXODUS_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
          EXODUS_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      EXODUS_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXODUS_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXODUS_CLERK_JWT_TEMPLATE: "template_ci",
      VITE_CLERK_JWT_TEMPLATE: "template_ci",
      EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "template_ci",
      EXODUS_RELAY_URL: "https://ci.example.test",
      VITE_EXODUS_RELAY_URL: "https://ci.example.test",
    });
  });

  it("reads .env files only when includeEnvFiles is set", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "EXODUS_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "EXODUS_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot, includeEnvFiles: true }).EXODUS_RELAY_URL).toBe(
      "https://local.example.test",
    );
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
