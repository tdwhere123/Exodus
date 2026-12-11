// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
// Launches a packaged desktop app against a seeded Exodus home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { _electron, type ElectronApplication } from "playwright-core";
import type { startLocalModelEndpoint } from "../../apps/server/test/testkit/model/localModelEndpoint.ts";

import {
  BOT_NAME,
  FRESH_BOT_NAME,
  HOME_BOT_NAME,
  seedBotHistory,
} from "./desktop-smoke/seedBotHistory.ts";

const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;
const SMOKE_MODEL = "exodus-smoke/desktop";
const SMOKE_PROMPT = "Acknowledge this packaged desktop prompt.";
const SMOKE_REPLY = "The packaged Exodus backend reached its loopback model.";

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
    "macos-bundled-conversation": { type: "boolean", default: false },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>] [--macos-bundled-conversation]",
  );
const checkBundledConversation = values["macos-bundled-conversation"];
const platform = HostProcess.Platform.defaultValue();
if (checkBundledConversation && (platform !== "darwin" || values.app !== undefined))
  throw new Error("Bundled conversation validation expects a packaged macOS executable.");
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-desktop-launch-"));
const exodusHome = NodePath.join(home, "exodus");
const databasePath = NodePath.join(exodusHome, "userdata/statev2.sqlite");
const interruptedPersona = NodePath.join(
  exodusHome,
  "userdata",
  "persona",
  "user",
  "about_me",
  ".persona-tmp-native-smoke",
);

let step = "preparing the seeded Bot conversations";
let app: ElectronApplication | undefined;
let endpoint: Awaited<ReturnType<typeof startLocalModelEndpoint>> | undefined;
const modelRequest = Promise.withResolvers<boolean>();
try {
  seedBotHistory({
    databasePath,
    exodusHome,
    model: checkBundledConversation ? { instanceId: "pi", slug: SMOKE_MODEL } : null,
  });
  if (checkBundledConversation) {
    step = "configuring a loopback-only model in the disposable profile";
    const model = await import("../../apps/server/test/testkit/model/localModelEndpoint.ts");
    endpoint = await model.startLocalModelEndpoint({
      chunks: [{ text: SMOKE_REPLY }],
      beforeReply: () => {
        modelRequest.resolve(true);
        return Promise.resolve();
      },
    });
    NodeFS.mkdirSync(NodePath.dirname(interruptedPersona), { recursive: true, mode: 0o700 });
    NodeFS.writeFileSync(interruptedPersona, "interrupted synthetic Persona publication", {
      mode: 0o600,
    });
    const agentDir = NodePath.join(exodusHome, "pi", "agent");
    NodeFS.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
    NodeFS.writeFileSync(
      NodePath.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "exodus-smoke": {
            baseUrl: endpoint.baseUrl,
            api: "openai-completions",
            apiKey: "fixture-only",
            models: [
              { id: "desktop", name: "Exodus smoke", contextWindow: 32_768, maxTokens: 4096 },
            ],
          },
        },
      }),
      { mode: 0o600 },
    );
  }
  step = "launching the app";
  app = await _electron.launch({
    executablePath: executable,
    // Use Playwright's Linux runner default, but never pass --no-sandbox to the native Mac check.
    chromiumSandbox: platform === "darwin",
    args: [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      ...(checkBundledConversation ? ["--lang=en-US"] : []),
    ],
    // HOME stays real: on macOS a fake HOME has no login keychain, and safeStorage blocks the
    // main process on a keychain dialog. macOS keeps its Electron profile in the runner's HOME.
    env: {
      // The dedicated native check runs in an account-free hosted runner; don't pass through provider
      // keys, Electron/Node options or CI tokens. HOME remains the runner's disposable keychain HOME.
      ...(checkBundledConversation
        ? {
            HOME: process.env.HOME ?? home,
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            LANG: "en_US.UTF-8",
          }
        : process.env),
      XDG_CONFIG_HOME: NodePath.join(home, ".config"),
      XDG_DATA_HOME: NodePath.join(home, ".local/share"),
      EXODUS_HOME: exodusHome,
      EXODUS_TELEMETRY_ENABLED: "false",
      EXODUS_DISABLE_AUTO_UPDATE: "true",
    },
    timeout: STEP_TIMEOUT_MS,
  });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const page = await app.firstWindow({ timeout: STEP_TIMEOUT_MS });
  try {
    const contacts = page.locator('[data-relation="contacts-rail"]');
    const messages = page.locator('[data-slot="conversation-timeline-message"]');
    step = "reading the Main Bot's seeded conversation";
    await contacts
      .getByRole("button", { name: new RegExp(HOME_BOT_NAME) })
      .click({ timeout: STEP_TIMEOUT_MS });
    await messages
      .getByText("A second thread so the sidebar has a list.", { exact: true })
      .waitFor({ timeout: STEP_TIMEOUT_MS });
    step = `opening the "${BOT_NAME}" contact`;
    await contacts
      .getByRole("button", { name: new RegExp(BOT_NAME) })
      .click({ timeout: STEP_TIMEOUT_MS });
    step = "reading the seeded conversation message";
    await messages.getByText(THREAD_MESSAGE, { exact: true }).waitFor({ timeout: STEP_TIMEOUT_MS });
    if (checkBundledConversation) {
      NodeAssert.ok(endpoint, "The isolated model fixture must be running.");
      step = "checking packaged startup recovered the interrupted Persona publication";
      NodeAssert.equal(NodeFS.existsSync(interruptedPersona), false);
      step = "opening the new Bot with no existing conversation binding";
      await contacts
        .getByRole("button", { name: new RegExp(FRESH_BOT_NAME) })
        .click({ timeout: STEP_TIMEOUT_MS });
      step = "entering and clicking Send for the first message";
      await page
        .locator('[data-slot="composer-input"]')
        .fill(SMOKE_PROMPT, { timeout: STEP_TIMEOUT_MS });
      await page.locator('[data-slot="composer-send-button"]').click({ timeout: STEP_TIMEOUT_MS });
      step = "waiting for the first user message to appear in the timeline";
      await messages.getByText(SMOKE_PROMPT, { exact: true }).waitFor({ timeout: STEP_TIMEOUT_MS });
      step = "waiting for bundled Pi to reach the loopback model";
      const reachedModel = await Promise.race([
        modelRequest.promise,
        NodeTimersPromises.setTimeout(STEP_TIMEOUT_MS, false, { ref: false }),
      ]);
      NodeAssert.equal(reachedModel, true, "No valid loopback model request was received.");
      step = "waiting for the first loopback reply to render in the timeline";
      await messages.getByText(SMOKE_REPLY, { exact: true }).waitFor({ timeout: STEP_TIMEOUT_MS });
      NodeAssert.equal(endpoint.requestCount, 1);
      NodeAssert.ok(endpoint.requests[0]?.rawBody.includes(SMOKE_PROMPT));
      console.log(
        "Packaged Host and bundled Pi completed one dialog turn on the native architecture.",
      );
    }
  } catch (error) {
    if (checkBundledConversation) {
      const sendStates = await page
        .locator('[data-slot="composer-send-status"]')
        .evaluateAll((markers) =>
          markers
            .map((marker) => marker.getAttribute("data-status"))
            .filter(
              (state) =>
                state === "sending" ||
                state === "queued" ||
                state === "unknown" ||
                state === "error",
            ),
        )
        .catch(() => []);
      console.error(
        "Native smoke stage evidence:",
        JSON.stringify({
          sendStates,
          loopbackRequests: endpoint?.requestCount ?? 0,
          receivedPrompt:
            endpoint?.requests.some((request) => request.rawBody.includes(SMOKE_PROMPT)) ?? false,
        }),
      );
    }
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await page
      .screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 })
      .catch(() => {});
    throw error;
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  console.error(error instanceof Error ? error.message : error);
  const logs = NodePath.join(exodusHome, "userdata/logs");
  if (NodeFS.existsSync(logs)) {
    NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
    const serverLog = NodePath.join(logs, "server-child.log");
    if (NodeFS.existsSync(serverLog)) {
      console.error("\nLast backend output (server-child.log):");
      console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
    }
  }
  process.exitCode = 1;
} finally {
  if (app) {
    // A hung app never finishes closing; kill it so the job does not wait for its timeout.
    // Playwright drops the process handle once the app closes, so read it first.
    const child = app.process();
    const closed = app.close().catch(() => {});
    await Promise.race([closed, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  await endpoint?.[Symbol.asyncDispose]();
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
