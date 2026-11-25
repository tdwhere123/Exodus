// @effect-diagnostics nodeBuiltinImport:off - isolated Codex files exercise the eval startup boundary.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { proxyConfig } from "./proxy.ts";

describe("proxyConfig", () => {
  it.each([false, true])("uses only explicit settings with CODEX_HOME override %s", (override) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-evals-proxy-"));
    using _home = {
      [Symbol.dispose]: () => {
        vi.unstubAllEnvs();
        NodeFS.rmSync(home, { recursive: true });
      },
    };
    const configDir = NodePath.join(home, override ? "custom-config" : ".codex");
    NodeFS.mkdirSync(configDir);
    NodeFS.writeFileSync(
      NodePath.join(configDir, "config.toml"),
      'model_provider = "fixture"\n[model_providers.fixture]\nbase_url = "https://ambient.example/v1"\nrequires_openai_auth = true\n',
    );
    NodeFS.writeFileSync(
      NodePath.join(configDir, "auth.json"),
      JSON.stringify({ OPENAI_API_KEY: "ambient-codex-key" }),
    );
    vi.stubEnv("HOME", home);
    vi.stubEnv("CODEX_HOME", override ? configDir : undefined);
    vi.stubEnv("OPENAI_API_KEY", "ambient-openai-key");
    vi.stubEnv("EXODUS_EVAL_BASE_URL", undefined);
    vi.stubEnv("EXODUS_EVAL_API_KEY", undefined);
    vi.stubEnv("EXODUS_EVAL_HEADERS_JSON", undefined);

    expect(() => proxyConfig()).toThrow(/Set EXODUS_EVAL_BASE_URL/);

    vi.stubEnv("EXODUS_EVAL_BASE_URL", "http://127.0.0.1:4321/v1/");
    expect(proxyConfig()).toEqual({ url: "http://127.0.0.1:4321/v1", headers: {} });

    vi.stubEnv("EXODUS_EVAL_API_KEY", "explicit-eval-key");
    vi.stubEnv("EXODUS_EVAL_HEADERS_JSON", '{"X-Trace":"eval","authorization":"overridden"}');
    expect(proxyConfig()).toEqual({
      url: "http://127.0.0.1:4321/v1",
      headers: { authorization: "Bearer explicit-eval-key", "x-trace": "eval" },
    });
  });

  it.each(["proxy.example", "file:///tmp/eval", "https://secret@proxy.example/v1"])(
    "requires a usable HTTP(S) API base URL",
    (url) => {
      expect(() => proxyConfig({ EXODUS_EVAL_BASE_URL: url })).toThrow(/EXODUS_EVAL_BASE_URL/);
    },
  );

  it.each(["not JSON", "[]", '{"x-trace":42}', '{"bad name":"value"}'])(
    "rejects invalid explicit headers",
    (headers) => {
      expect(() =>
        proxyConfig({
          EXODUS_EVAL_BASE_URL: "https://proxy.example/v1",
          EXODUS_EVAL_HEADERS_JSON: headers,
        }),
      ).toThrow(/EXODUS_EVAL_HEADERS_JSON/);
    },
  );
});
