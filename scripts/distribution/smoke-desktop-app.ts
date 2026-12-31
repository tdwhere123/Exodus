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
import { _electron, type ElectronApplication, type Page } from "playwright-core";
import type * as InstalledMainTools from "../../apps/server/test/testkit/model/installedMainTools.ts";
import type { startLocalModelEndpoint } from "../../apps/server/test/testkit/model/localModelEndpoint.ts";
import { prepareInstalledMainStop } from "./desktop-smoke/installedMainStop.ts";

import {
  quitNormally,
  readInstalledExchange,
  waitForInstalledExchange,
} from "./desktop-smoke/installedConversation.ts";
import {
  BOT_NAME,
  FRESH_BOT_NAME,
  HOME_BOT_NAME,
  seedBotHistory,
  seedFreshNativeBot,
} from "./desktop-smoke/seedBotHistory.ts";

const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;
const SMOKE_MODEL = "exodus-smoke/desktop";
let smokePrompt = "Acknowledge this packaged desktop prompt.";
const SMOKE_REPLY = "The packaged Exodus backend reached its loopback model.";
const SANDBOX_OPT_OUTS = [
  "no-sandbox",
  "disable-setuid-sandbox",
  "disable-seccomp-filter-sandbox",
  "disable-namespace-sandbox",
  "disable-gpu-sandbox",
];

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
    "macos-bundled-conversation": { type: "boolean", default: false },
    "macos-installed-roundtrip": { type: "boolean", default: false },
    "macos-installed-main-stop": { type: "boolean", default: false },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>] [--macos-bundled-conversation] [--macos-installed-roundtrip] [--macos-installed-main-stop]",
  );
const checkBundledConversation = values["macos-bundled-conversation"];
const checkInstalledRoundtrip = values["macos-installed-roundtrip"];
const checkInstalledMainStop = values["macos-installed-main-stop"];
const checkInstalledMainTools = checkInstalledRoundtrip && !checkInstalledMainStop;
if (checkInstalledMainStop && !checkInstalledRoundtrip)
  throw new Error("Installed Main Stop requires installed roundtrip validation.");
if (checkInstalledRoundtrip && !checkBundledConversation)
  throw new Error("Installed roundtrip requires bundled conversation validation.");
const platform = HostProcess.Platform.defaultValue();
const architecture = HostProcess.Architecture.defaultValue();
if (checkBundledConversation && (platform !== "darwin" || values.app !== undefined))
  throw new Error("Bundled conversation validation expects a packaged macOS executable.");
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-desktop-launch-"));
const exodusHome = NodePath.join(home, "exodus");
const databasePath = NodePath.join(exodusHome, "userdata/statev2.sqlite");
const runtimeStatePath = NodePath.join(exodusHome, "userdata/server-runtime.json");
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
let installedMainTools: typeof InstalledMainTools | undefined;
let mainStop: Awaited<ReturnType<typeof prepareInstalledMainStop>> | undefined;
let nativeConversationId: string | undefined;
const modelRequest = Promise.withResolvers<boolean>();

function launchDesktop(executablePath: string) {
  return _electron.launch({
    executablePath,
    ...(checkInstalledRoundtrip ? { cwd: home } : {}),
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
      ...(checkInstalledRoundtrip ? { EXODUS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false" } : {}),
    },
    timeout: STEP_TIMEOUT_MS,
  });
}

async function windowForSmoke(current: ElectronApplication) {
  if (!checkInstalledRoundtrip) return current.firstWindow({ timeout: STEP_TIMEOUT_MS });
  // Ignore the packaged app's native connecting splash; wait for its actual product renderer.
  const until = performance.now() + STEP_TIMEOUT_MS;
  let page: Page | undefined;
  do {
    page = current.windows().find((window) => {
      const url = new URL(window.url());
      return url.protocol === "exodus:" && url.host === "app" && !url.username && !url.password;
    });
    if (page !== undefined) break;
    await NodeTimersPromises.setTimeout(100);
  } while (performance.now() < until);
  NodeAssert.ok(page, "The installed product renderer did not open.");
  const renderer = await current.browserWindow(page);
  const settings = await renderer.evaluate((window) => {
    const preferences = window.webContents.getLastWebPreferences();
    return {
      sandbox: preferences.sandbox === true,
      contextIsolation: preferences.contextIsolation === true,
      nodeIntegration: preferences.nodeIntegration === true,
    };
  });
  NodeAssert.deepEqual(settings, { sandbox: true, contextIsolation: true, nodeIntegration: false });
  const processDetails = await current.evaluate(({ app }, switches) => {
    // This callback runs in the installed Electron main process, not the harness host.
    const runtimeOs = process.getBuiltinModule("node:os");
    return {
      packaged: app.isPackaged,
      executable: process.execPath,
      platform: runtimeOs.platform(),
      arch: runtimeOs.arch(),
      optedOut: switches.some((key) => app.commandLine.hasSwitch(key)),
    };
  }, SANDBOX_OPT_OUTS);
  NodeAssert.deepEqual(processDetails, {
    packaged: true,
    executable: NodeFS.realpathSync(executable!),
    platform: "darwin",
    arch: architecture,
    optedOut: false,
  });
  return page;
}

async function checkRuntimeReady() {
  const until = performance.now() + STEP_TIMEOUT_MS;
  do {
    if (NodeFS.existsSync(runtimeStatePath)) return;
    await NodeTimersPromises.setTimeout(100);
  } while (performance.now() < until);
  throw new Error("The disposable native Host did not publish runtime ownership.");
}

async function quitInstalledDesktop(current: ElectronApplication) {
  await checkRuntimeReady();
  await quitNormally(current, STEP_TIMEOUT_MS);
  NodeAssert.equal(
    NodeFS.existsSync(runtimeStatePath),
    false,
    "Host ownership survived desktop quit.",
  );
}

try {
  const modelSelection = { instanceId: "pi", slug: SMOKE_MODEL };
  if (!checkInstalledRoundtrip) {
    seedBotHistory({
      databasePath,
      exodusHome,
      model: checkBundledConversation ? modelSelection : null,
    });
  }
  if (checkBundledConversation) {
    step = "configuring a loopback-only model in the disposable profile";
    if (checkInstalledMainTools) {
      installedMainTools =
        await import("../../apps/server/test/testkit/model/installedMainTools.ts");
      smokePrompt = installedMainTools.installedMainPrompt;
      endpoint = await installedMainTools.startInstalledMainTools(SMOKE_REPLY, () => {
        modelRequest.resolve(true);
        return Promise.resolve();
      });
    } else {
      const model = await import("../../apps/server/test/testkit/model/localModelEndpoint.ts");
      if (checkInstalledMainStop) {
        mainStop = await prepareInstalledMainStop({
          prompt: smokePrompt,
          nextPrompt: "Send once after the stopped native conversation is resumed.",
          reply: SMOKE_REPLY,
          lateReply: "This canceled model reply must not be shown or persisted.",
        });
        endpoint = await model.startLocalModelEndpoint(...mainStop.replies);
      } else {
        endpoint = await model.startLocalModelEndpoint({
          chunks: [{ text: SMOKE_REPLY }],
          beforeReply: () => {
            modelRequest.resolve(true);
            return Promise.resolve();
          },
        });
      }
    }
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
  if (checkInstalledRoundtrip) {
    step = "bootstrapping a fresh database from the installed product";
    NodeAssert.equal(NodeFS.existsSync(databasePath), false);
    app = await launchDesktop(executable);
    const initial = await windowForSmoke(app);
    await initial.locator('[data-slot="onboarding-flow"][data-status="ready"]').waitFor({
      state: "visible",
      timeout: STEP_TIMEOUT_MS,
    });
    NodeAssert.equal(NodeFS.existsSync(interruptedPersona), false);
    NodeAssert.equal(endpoint?.requestCount, 0);
    step = "quitting the fresh installed product before preparing an unbound Bot";
    await quitInstalledDesktop(app);
    app = undefined;
    step = "preparing the sole disposable Bot on the product-generated schema";
    nativeConversationId = seedFreshNativeBot({ databasePath, model: modelSelection });
  }
  step = "launching the app";
  app = await launchDesktop(executable);
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const page = await windowForSmoke(app);
  try {
    const contacts = page.locator('[data-relation="contacts-rail"]');
    const messages = page.locator('[data-slot="conversation-timeline-message"]');
    if (!checkInstalledRoundtrip) {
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
      await messages
        .getByText(THREAD_MESSAGE, { exact: true })
        .waitFor({ timeout: STEP_TIMEOUT_MS });
    }
    if (mainStop) {
      NodeAssert.ok(endpoint && nativeConversationId && app);
      NodeAssert.equal(NodeFS.existsSync(interruptedPersona), false);
      await mainStop.run({
        page,
        databasePath,
        conversationId: nativeConversationId,
        endpoint,
        model: "desktop",
        async closeApp() {
          NodeAssert.ok(app);
          await quitInstalledDesktop(app);
          app = undefined;
        },
        async reopenApp() {
          NodeAssert.equal(app, undefined);
          app = await launchDesktop(executable);
          return windowForSmoke(app);
        },
        markStage: (next) => {
          step = next;
        },
        timeLimit: STEP_TIMEOUT_MS,
      });
      console.log(
        "Installed Main stopped the live provider request and resumed exactly once after app relaunch.",
      );
    } else if (checkBundledConversation) {
      NodeAssert.ok(endpoint, "The isolated model fixture must be running.");
      step = "checking packaged startup recovered the interrupted Persona publication";
      NodeAssert.equal(NodeFS.existsSync(interruptedPersona), false);
      step = "opening the new Bot with no existing conversation binding";
      await contacts
        .getByRole("button", { name: new RegExp(FRESH_BOT_NAME) })
        .click({ timeout: STEP_TIMEOUT_MS });
      step = "entering and clicking Send for the first message";
      const composer = checkInstalledRoundtrip
        ? page.locator('[data-slot="exodus-composer"][data-target-kind="main"]')
        : page;
      if (checkInstalledRoundtrip) {
        await page
          .locator(
            '[data-slot="exodus-composer"][data-target-kind="main"]:is([data-thread-status="no_thread"],[data-thread-status="ready"])',
          )
          .waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
      }
      await composer.locator('[data-slot="composer-input"]').fill(smokePrompt, {
        timeout: STEP_TIMEOUT_MS,
      });
      await composer
        .locator('[data-slot="composer-send-button"]')
        .click({ timeout: STEP_TIMEOUT_MS });
      step = "waiting for the first user message to appear in the timeline";
      await messages.getByText(smokePrompt, { exact: true }).waitFor({ timeout: STEP_TIMEOUT_MS });
      step = "waiting for bundled Pi to reach the loopback model";
      const reachedModel = await Promise.race([
        modelRequest.promise,
        NodeTimersPromises.setTimeout(STEP_TIMEOUT_MS, false, { ref: false }),
      ]);
      NodeAssert.equal(reachedModel, true, "No valid loopback model request was received.");
      step = "waiting for the first loopback reply to render in the timeline";
      await messages.getByText(SMOKE_REPLY, { exact: true }).waitFor({ timeout: STEP_TIMEOUT_MS });
      const expectedRequestCount = installedMainTools
        ? installedMainTools.installedMainRequestCount
        : 1;
      if (installedMainTools) {
        step = "waiting for the Main tool card to render in the timeline";
        const firstCard = page
          .locator('[data-slot="rich-content-view"]')
          .getByText(installedMainTools.installedMainCardText, { exact: true });
        await firstCard.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
        NodeAssert.equal(await firstCard.count(), 1);
      }
      NodeAssert.equal(endpoint.requestCount, expectedRequestCount);
      NodeAssert.ok(endpoint.requests[0]?.rawBody.includes(smokePrompt));
      if (checkInstalledRoundtrip) {
        const request = endpoint.requests[0];
        NodeAssert.ok(request);
        const { model, messages: history } = request.body as {
          readonly model: string;
          readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>;
        };
        NodeAssert.equal(request.method, "POST");
        NodeAssert.equal(request.url, "/v1/chat/completions");
        NodeAssert.equal(model, "desktop");
        NodeAssert.ok(
          history.some(
            ({ role, content }) => role === "user" && JSON.stringify(content).includes(smokePrompt),
          ),
        );
        step = "verifying Main tool calls and native platform evidence";
        NodeAssert.ok(installedMainTools);
        installedMainTools.verifyInstalledMainTools(endpoint, "darwin", architecture, exodusHome);
      }
      console.log(
        "Packaged Host and bundled Pi completed one dialog turn on the native architecture.",
      );
      if (checkInstalledRoundtrip) {
        const exchangeInput = {
          databasePath,
          botName: FRESH_BOT_NAME,
          prompt: smokePrompt,
          reply: SMOKE_REPLY,
        };
        step = "waiting for the native first turn's exact durable exchange";
        const before = await waitForInstalledExchange(exchangeInput, STEP_TIMEOUT_MS);
        step = "normal application quit after the first turn";
        await quitInstalledDesktop(app);
        app = undefined;
        NodeAssert.deepEqual(readInstalledExchange(exchangeInput), before);
        console.log("Installed app closed normally; the exact completed exchange survived quit.");

        step = "relaunching the same installed app and disposable profile";
        app = await launchDesktop(executable);
        const reopened = await windowForSmoke(app);
        step = "reading the persisted first turn after installed relaunch";
        await reopened
          .locator('[data-relation="contacts-rail"]')
          .getByRole("button", { name: new RegExp(FRESH_BOT_NAME) })
          .click({ timeout: STEP_TIMEOUT_MS });
        const reopenedMessages = reopened.locator('[data-slot="conversation-timeline-message"]');
        for (const [author, text] of [
          ["user", smokePrompt],
          ["assistant", SMOKE_REPLY],
        ] as const) {
          const row = reopenedMessages
            .and(reopened.locator(`[data-author="${author}"]`))
            .getByText(text, { exact: true });
          await row.waitFor({ timeout: STEP_TIMEOUT_MS });
          NodeAssert.equal(await row.count(), 1);
        }
        NodeAssert.ok(installedMainTools);
        step = "reading the persisted Main tool card after installed relaunch";
        const reopenedCard = reopened
          .locator('[data-slot="rich-content-view"]')
          .getByText(installedMainTools.installedMainCardText, { exact: true });
        await reopenedCard.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
        NodeAssert.equal(await reopenedCard.count(), 1);
        NodeAssert.deepEqual(readInstalledExchange(exchangeInput), before);
        step = "closing the relaunched installed app normally without replay";
        await quitInstalledDesktop(app);
        app = undefined;
        NodeAssert.equal(endpoint.requestCount, expectedRequestCount);
        NodeAssert.deepEqual(readInstalledExchange(exchangeInput), before);
        console.log(
          "Installed app relaunched and read the exact same user/assistant message IDs without another model request.",
        );
      }
    }
  } catch (error) {
    if (checkInstalledMainStop) throw error;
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
            endpoint?.requests.some((request) => request.rawBody.includes(smokePrompt)) ?? false,
        }),
      );
    }
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await page
      .screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 })
      .catch(() => {});
    throw error;
  }
  if (!checkInstalledRoundtrip) {
    console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
  }
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  if (checkInstalledMainStop) {
    console.error("Native Main Stop loopback requests:", endpoint?.requestCount ?? 0);
  } else {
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
  }
  process.exitCode = 1;
} finally {
  mainStop?.release();
  if (app) {
    // A failed installed quit stays failed. Cleanup must not issue a second Quit and
    // accidentally exercise the product's intentional forced-exit-on-repeated-quit path.
    const child = app.process();
    if (!checkInstalledRoundtrip) {
      const closed = app.close().catch(() => {});
      await Promise.race([
        closed,
        NodeTimersPromises.setTimeout(10_000, undefined, { ref: false }),
      ]);
    }
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  await endpoint?.[Symbol.asyncDispose]();
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
