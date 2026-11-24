// @effect-diagnostics nodeBuiltinImport:off - Tests verify real TCP port reservation, readiness checks, and child process teardown.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodeProcess from "node:process";
import { describe, expect, it } from "@effect/vitest";

import { reserveAvailablePort, stopProcess, waitForPort } from "./fixtureServer.ts";

describe("fixtureServer", () => {
  it("reserves an available loopback TCP port that a server can bind", async () => {
    const port = await reserveAvailablePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThanOrEqual(65535);

    const server = NodeNet.createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve());
      });
      await waitForPort(port, "test server", 2_000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("terminates a running child process cleanly with stopProcess", async () => {
    const child = NodeChildProcess.spawn(NodeProcess.execPath, ["-e", "process.stdin.resume()"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    await stopProcess(child);
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  });
});
