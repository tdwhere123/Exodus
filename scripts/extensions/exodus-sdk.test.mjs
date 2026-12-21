import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeEvents from "node:events";
import { expect, it } from "vite-plus/test";
import { buildSdk } from "./build-sdk.mjs";

it("ships an offline author kit and serves only immutable published bytes on loopback", async () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-sdk-author-"));
  const options = { cwd, env: { HOME: cwd, TMPDIR: cwd } };
  const sdk = "sdk/exodus-sdk.mjs";
  const cli = (...args) =>
    NodeChildProcess.spawnSync(process.execPath, [sdk, ...args], { ...options, encoding: "utf8" });
  const serve = async (...args) => {
    const server = NodeChildProcess.spawn(
      process.execPath,
      [sdk, "serve", "source", ...args],
      options,
    );
    const lines = NodeReadline.createInterface({ input: server.stdout });
    const [value] = await NodeEvents.once(lines, "line");
    lines.close();
    const { origin } = JSON.parse(value);
    return {
      origin,
      async close() {
        const exited = NodeEvents.once(server, "exit");
        server.kill();
        await exited;
      },
    };
  };
  let running;
  try {
    await buildSdk(NodePath.join(cwd, "sdk"));
    const pkg = {
      manifest: {
        apiVersion: 1,
        id: "studio.notices",
        version: "1.0.0",
        provides: { name: "studio.alerts", major: 2 },
        input: "document",
      },
      view: "lines",
      title: "Warnings",
      permissions: ["selection", "manualInput"],
      program: { apiVersion: 1, steps: [{ op: "keepLines", contains: "WARN" }] },
      tests: [{ input: "ok\nWARN read", expected: "WARN read" }],
    };
    NodeFS.writeFileSync(NodePath.join(cwd, "source.json"), JSON.stringify(pkg, null, 2));
    expect(cli("build", "source.json", "v1.json").status).toBe(0);
    expect(cli("test", "v1.json").status).toBe(0);
    const bytes = NodeFS.readFileSync(NodePath.join(cwd, "v1.json"));
    const digest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    const publish = (path) => cli("publish", path, "source");
    expect(JSON.parse(publish("v1.json").stdout).digest).toBe(digest);
    expect(publish("v1.json").status).toBe(0);
    expect(publish("source.json").stderr).toContain("Version conflict");

    running = await serve();
    expect(running.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const catalog = running.origin + "/v1/catalog";
    const download = running.origin + "/v1/packages/" + digest;
    const record = { id: pkg.manifest.id, version: pkg.manifest.version, digest, withdrawn: false };
    expect(await (await fetch(catalog)).json()).toEqual({ apiVersion: 1, releases: [record] });
    expect(Buffer.from(await (await fetch(download)).arrayBuffer())).toEqual(bytes);
    expect((await fetch(catalog, { method: "POST" })).status).toBe(405);

    pkg.manifest.version = "2.0.0";
    pkg.tests[0].expected = "wrong";
    NodeFS.writeFileSync(NodePath.join(cwd, "v2.json"), JSON.stringify(pkg));
    expect(publish("v2.json").stderr).toContain("Failed tests");
    expect((await (await fetch(catalog)).json()).releases).toEqual([record]);
    expect(cli("withdraw", record.id, record.version, "source").status).toBe(0);
    expect((await fetch(download)).status).toBe(410);
    expect(publish("v1.json").stderr).toContain("Release withdrawn");
    const { port } = new URL(running.origin);
    await running.close();
    running = undefined;
    running = await serve(port);
    expect((await (await fetch(catalog)).json()).releases).toEqual([
      { ...record, withdrawn: true },
    ]);
  } finally {
    await running?.close();
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
});
