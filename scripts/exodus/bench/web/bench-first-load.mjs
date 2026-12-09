// Internal first-load sampler. Only bench-first-load-host.mjs creates the isolated Host and browser state.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeURL from "node:url";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

const warmup = 1;
const source = (env) => {
  if (env.EXODUS_BENCH_SOURCE_SHA && env.EXODUS_BENCH_SOURCE_VERIFY) {
    if (!/^[0-9a-f]{40}$/.test(env.EXODUS_BENCH_SOURCE_SHA))
      throw Error("Expected 40-hex verified source SHA");
    return {
      sourceSha: env.EXODUS_BENCH_SOURCE_SHA,
      verify: env.EXODUS_BENCH_SOURCE_VERIFY,
    };
  }
  const cwd = NodeURL.fileURLToPath(new URL("../../../../", import.meta.url));
  const git = (args) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  if (NodePath.resolve(git(["rev-parse", "--show-toplevel"])) !== NodePath.resolve(cwd))
    throw Error("Source checkout not identified");
  git([
    "diff",
    "--quiet",
    "HEAD",
    "--",
    "apps",
    "packages",
    "scripts/lib",
    "package.json",
    "pnpm-lock.yaml",
  ]);
  return {
    sourceSha: git(["rev-parse", "HEAD"]),
    verify:
      "tracked production inputs clean vs checkout HEAD; generated build identity must be recorded separately",
  };
};
function observations(rows, units) {
  return rows.flatMap((row, iteration) =>
    Object.entries(units).map(([name, unit]) => ({
      name,
      unit,
      value: row[name],
      iteration: iteration + 1,
    })),
  );
}
const loopback = (hostname) => ["127.0.0.1", "localhost", "[::1]"].includes(hostname);
const hash = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const round = (x) => Math.round(x * 100) / 100;
const percentile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
// Fingerprint after the timed launches, so hashing cannot warm file bodies for the measurement.
async function inventory(folder) {
  const identity = NodeCrypto.createHash("sha256");
  let bytes = 0,
    files = 0;
  async function visit(relative) {
    const entries = await NodeFSP.readdir(NodePath.join(folder, relative), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const name = NodePath.posix.join(relative, entry.name),
        file = NodePath.join(folder, name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) {
        const digest = NodeCrypto.createHash("sha256");
        for await (const part of NodeFS.createReadStream(file)) {
          bytes += part.byteLength;
          digest.update(part);
        }
        identity.update(name + "\0" + digest.digest("hex") + "\n");
        files++;
      } else throw Error("Unsupported nonregular dist entry: " + name);
    }
  }
  await visit("");
  return { bytes, files, manifestSha256: identity.digest("hex") };
}
async function runSample(browser, url, folder, state, expectedMessage) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    serviceWorkers: "block",
    storageState: state,
  });
  try {
    await context.route("**/*", (route) => {
      const req = new URL(route.request().url());
      return ["http:", "https:"].includes(req.protocol) && req.origin !== url.origin
        ? route.abort("blockedbyclient")
        : route.continue();
    });
    await context.routeWebSocket("**/*", (route) => {
      if (new URL(route.url()).host === url.host) route.connectToServer();
      else route.close();
    });
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    await session.send("Network.setCacheDisabled", { cacheDisabled: true });
    const requests = new Map(),
      responses = new Map();
    session.on("Network.requestWillBeSent", ({ requestId, request, type }) => {
      const item = new URL(request.url);
      if (
        item.origin === url.origin &&
        ([
          "Document",
          "Script",
          "Stylesheet",
          "Image",
          "Media",
          "Font",
          "TextTrack",
          "Manifest",
        ].includes(type) ||
          item.pathname.startsWith("/assets/"))
      )
        requests.set(requestId, { type, encoded: 0, done: false });
    });
    session.on("Network.dataReceived", ({ requestId, encodedDataLength }) => {
      const item = requests.get(requestId);
      if (item) item.encoded += encodedDataLength;
    });
    session.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => {
      const item = requests.get(requestId);
      if (item) {
        item.encoded = encodedDataLength;
        item.done = true;
      }
    });
    page.on("response", (response) => {
      const u = new URL(response.url());
      if (u.origin === url.origin && u.pathname.endsWith(".js"))
        responses.set(u.pathname, response);
    });
    const nav = await page.goto(url.href, { waitUntil: "commit", timeout: 30000 });
    if (!nav?.ok()) throw Error("Isolated production document not reachable");
    const editor = page
      .locator(
        '[data-slot="composer-input"]:visible, [data-testid="composer-editor"][contenteditable="true"]:visible',
      )
      .first();
    // Actionability includes visibility, editability and hit testing. No model calls; never submit.
    await editor.click({ timeout: 30000 });
    const empty = await editor.evaluate((el) => (el.value ?? el.textContent ?? "").trim() === "");
    if (!empty)
      throw Error("Benchmark requires an empty disposable draft; existing draft was not modified");
    await page.keyboard.insertText("exodus-b2");
    const timing = await editor.evaluate((el) => {
      if ((el.value ?? el.textContent ?? "").trim() !== "exodus-b2")
        throw Error("Draft did not accept keyboard input");
      const paint = performance.getEntriesByName("first-contentful-paint")[0];
      if (!paint) throw Error("Missing first contentful paint");
      return { fcpMs: paint.startTime, inputConfirmedMs: performance.now() };
    });
    if (timing.inputConfirmedMs < timing.fcpMs)
      throw Error("Paint/input chronology was not observed");
    const counted = [...requests.values()].map((r) => ({ ...r }));
    if (!counted.length) throw Error("No navigation transport evidence");
    // Compare the actual served module body to the selected local dist, not just a matching filename.
    const entry = await page
      .locator('script[type="module"][src]')
      .evaluateAll((nodes) =>
        nodes.map((n) => new URL(n.src).pathname).find((p) => p.startsWith("/assets/")),
      );
    const response = responses.get(entry);
    if (
      !entry ||
      !response?.ok() ||
      hash(await response.body()) !==
        hash(await NodeFSP.readFile(NodePath.join(folder, "." + entry)))
    )
      throw Error("Loaded module does not match this dist");
    await page.getByText(expectedMessage, { exact: true }).waitFor({ timeout: 30000 });
    await editor.fill("");
    return {
      firstContentfulPaintMs: round(timing.fcpMs),
      navigationToInputMs: round(timing.inputConfirmedMs),
      firstPaintToInputMs: round(timing.inputConfirmedMs - timing.fcpMs),
      firstScreenEncodedBytes: counted.reduce((n, x) => n + x.encoded, 0),
      requestsAtInput: counted.length,
      inflightAtInput: counted.filter((x) => !x.done).length,
    };
  } finally {
    await context.close();
  }
}
export async function measureFirstLoad({
  browser,
  url,
  folder,
  state,
  expectedMessage,
  count,
  env,
}) {
  if (!loopback(url.hostname)) throw Error("Expected loopback fixture");
  const provenance = source(env);
  await runSample(browser, url, folder, state, expectedMessage);
  const samples = [];
  for (let i = 0; i < count; i++)
    samples.push(await runSample(browser, url, folder, state, expectedMessage));
  const totalDist = await inventory(folder);
  const metrics = {};
  for (const k of ["firstPaintToInputMs", "navigationToInputMs", "firstScreenEncodedBytes"])
    metrics[k] = {
      p50: percentile(
        samples.map((s) => s[k]),
        0.5,
      ),
      p95: percentile(
        samples.map((s) => s[k]),
        0.95,
      ),
    };
  console.log(
    JSON.stringify(
      {
        schemaVersion: 1,
        metric: "first-load",
        fixture: "isolated seeded Main/blank draft",
        scenario: "fresh Chromium context; cold cache; click, type, verify",
        ...provenance,
        environment: {
          platform: HostProcess.Platform.defaultValue(),
          arch: HostProcess.Architecture.defaultValue(),
          node: process.version,
          chromium: browser.version(),
          viewport: "1280x800",
        },
        warmup,
        repetitions: count,
        status: "measured",
        prerequisites: [
          "same production dist served by a disposable loopback Host",
          "seeded writable Main with empty draft",
        ],
        totalDist,
        samples: [
          { name: "totalDistBytes", unit: "bytes", value: totalDist.bytes },
          ...observations(samples, {
            firstContentfulPaintMs: "ms",
            navigationToInputMs: "ms",
            firstPaintToInputMs: "ms",
            firstScreenEncodedBytes: "bytes",
            requestsAtInput: "requests",
            inflightAtInput: "requests",
          }),
        ],
        metrics,
        transport:
          "same-origin browser document/script/style/image/font/media/manifest + /assets/* encoded bytes received at input; excludes APIs and post-input bytes; incomplete requests count only observed data",
      },
      null,
      2,
    ),
  );
}
if (import.meta.main) {
  console.error("Run bench-first-load-host.mjs to create a disposable fixture");
  process.exitCode = 1;
}
