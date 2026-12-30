// Agent shells carry real provider credentials (CLIProxy sets ANTHROPIC_AUTH_TOKEN and
// ANTHROPIC_BASE_URL) and the agent's own T3 state. Tests that read the ambient environment
// then pass or fail by who runs them. Tests that need one of these variables set it
// themselves. Set EXODUS_TEST_KEEP_PROVIDER_ENV=1 to keep them, for example for a live run.
const PROVIDER_ENV_PREFIXES = ["ANTHROPIC_", "CLAUDE_", "CODEX_", "OPENAI_", "EXODUS_"];

const KEPT_ENV = new Set([
  // CI sets these so the transfer budget integration test writes its report for the job summary.
  "EXODUS_TRANSFER_BUDGET_REPORT_PATH",
  "EXODUS_TRANSFER_BUDGET_RESULT_PATH",
  "EXODUS_TRANSFER_BUDGET_SCENARIOS_PATH",
  // Opt-in: points the HtmlRender tests at a headless browser, which they skip without.
  "EXODUS_TEST_HEADLESS_SHELL",
  "EXODUS_TEST_DOCUMENT_EXPORT",
  // CI pins a Pi binary for isolated provider tests without inheriting the host install.
  "EXODUS_TEST_PI_EXECUTABLE",
  "EXODUS_TEST_CODEGRAPH_BINARY",
  // The Linux journey explicitly opts into its disposable systemd unit.
  "EXODUS_TEST_DELEGATED_SCOPE",
  "EXODUS_TEST_DO_IT_PI",
]);

if (process.env.EXODUS_TEST_KEEP_PROVIDER_ENV !== "1") {
  for (const key of Object.keys(process.env)) {
    if (KEPT_ENV.has(key)) continue;
    if (PROVIDER_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      delete process.env[key];
    }
  }
}
