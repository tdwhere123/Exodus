import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

// An independent author uses only the distributed SDK inside a disposable directory.
export async function startJourneyPublisher(repo, temp, withTimeout) {
  const cwd = NodeFS.mkdtempSync(NodePath.join(temp, "author-"));
  const options = {
    cwd,
    env: { HOME: cwd, TMPDIR: cwd, PATH: NodePath.dirname(process.execPath) },
    stdio: ["ignore", "pipe", "pipe"],
  };
  const build = NodePath.join(repo, "scripts/exodus/extensions/build-sdk.mjs");
  NodeChildProcess.execFileSync(process.execPath, [build, "kit"], options);
  const sdk = "kit/exodus-sdk.mjs";
  const run = (...args) => NodeChildProcess.execFileSync(process.execPath, [sdk, ...args], options);
  const manifest = {
    apiVersion: 1,
    id: "studio.headings",
    version: "1.0.0",
    provides: { name: "studio.clean", major: 1 },
    input: "document",
  };
  const publish = (version, upgrade) => {
    const release = version + ".json";
    NodeFS.writeFileSync(
      NodePath.join(cwd, "source.json"),
      JSON.stringify({
        manifest: { ...manifest, version },
        author: "Lab Studio",
        title: "Heading cleaner",
        permissions: ["selection", "manualInput", ...(upgrade ? ["observationSummary"] : [])],
        program: {
          apiVersion: 1,
          steps: [{ op: "stripMarkdownHeadings" }, ...(upgrade ? [{ op: "uppercase" }] : [])],
        },
        tests: [{ input: "# Studio title", expected: upgrade ? "STUDIO TITLE" : "Studio title" }],
      }),
    );
    run("build", "source.json", release);
    run("test", release);
    run("publish", release, "catalog");
    return NodeFS.readFileSync(NodePath.join(cwd, release), "utf8");
  };
  const json = publish(manifest.version, false);
  const child = NodeChildProcess.spawn(process.execPath, [sdk, "serve", "catalog"], options);
  const lines = NodeReadline.createInterface({ input: child.stdout });
  const close = async () => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const exited = NodeEvents.once(child, "exit");
    child.kill();
    await exited;
  };
  try {
    const line = await withTimeout(lines[Symbol.asyncIterator]().next(), "Publisher startup");
    NodeAssert.equal(line.done, false);
    const url = new URL(JSON.parse(line.value).origin);
    NodeAssert.equal(url.hostname, "127.0.0.1");
    NodeAssert.ok(url.port);
    return {
      json,
      origin: url.origin,
      port: url.port,
      publishUpgrade: () => publish("1.1.0", true),
      withdraw: () => {
        run("withdraw", manifest.id, "1.1.0", "catalog");
        run("withdraw", manifest.id, manifest.version, "catalog");
      },
      [Symbol.asyncDispose]: close,
    };
  } catch (error) {
    await close();
    throw error;
  } finally {
    lines.close();
  }
}
