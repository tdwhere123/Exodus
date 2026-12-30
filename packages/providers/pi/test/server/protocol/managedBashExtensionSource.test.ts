import * as NodeModule from "node:module";
import { assert, describe, it } from "@effect/vitest";
import { SUBPROCESS_HOST_ENV_PREFIXES } from "@exodus/shared/host/env";

import { MANAGED_BASH_EXTENSION_SOURCE } from "../../../src/server/protocol/managedBashExtensionSource.ts";

describe("managedBashExtensionSource", () => {
  it("managed bash extension scrubs host and model secrets", () => {
    for (const expected of [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      ...SUBPROCESS_HOST_ENV_PREFIXES,
      "scrubManagedBashEnv",
    ]) {
      assert.include(MANAGED_BASH_EXTENSION_SOURCE, expected);
    }
    const marker = 'pi.on("user_bash"';
    const helperEnd = MANAGED_BASH_EXTENSION_SOURCE.indexOf(marker);
    assert.isAbove(helperEnd, 0);
    const body = MANAGED_BASH_EXTENSION_SOURCE.slice(
      MANAGED_BASH_EXTENSION_SOURCE.indexOf("const MANAGED_BASH_SCRUB_PREFIXES"),
      helperEnd,
    );
    const scrubManagedBashEnv = new Function(
      `return ${NodeModule.stripTypeScriptTypes(
        `(() => {\n${body}\nreturn scrubManagedBashEnv;\n})()`,
      )};`,
    )() as (env: Record<string, string | undefined>) => Record<string, string>;

    const legacyHostTokenKey = `${SUBPROCESS_HOST_ENV_PREFIXES[1]}_TOKEN`;
    const scrubbed = scrubManagedBashEnv({
      PATH: "/usr/bin",
      HOME: "/fake/home",
      OPENAI_API_KEY: "sk-secret",
      ANTHROPIC_API_KEY: "ant-secret",
      EXODUS_MCP_BEARER_TOKEN: "mcp-secret",
      [legacyHostTokenKey]: "host-secret",
      BASH_ENV: "/tmp/inject.sh",
      SAFE_VAR: "ok",
    });
    assert.deepEqual(scrubbed, { PATH: "/usr/bin", HOME: "/fake/home", SAFE_VAR: "ok" });
  });

  it("delegates native shell execution to Pi local operations without container metadata", () => {
    assert.include(MANAGED_BASH_EXTENSION_SOURCE, "createLocalBashOperations");
    assert.include(MANAGED_BASH_EXTENSION_SOURCE, "createLocalPowerShellOperations");
    assert.notInclude(MANAGED_BASH_EXTENSION_SOURCE, "isolatedExec");
    assert.notInclude(MANAGED_BASH_EXTENSION_SOURCE, "containerId");
    assert.notInclude(MANAGED_BASH_EXTENSION_SOURCE, "Linux container");
  });
});
