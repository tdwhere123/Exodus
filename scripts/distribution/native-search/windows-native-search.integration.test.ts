// @effect-diagnostics nodeBuiltinImport:off - Executes only pinned native tools in an owned disposable directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@exodus/shared/HostProcess";
import { PI_NATIVE_SEARCH_DIRECTORY } from "@exodus/shared/piNativeSearchBundle";
import { expect, it, vi } from "vite-plus/test";
import pins from "../../../pins.json" with { type: "json" };
import { provisionMissingPiSearchTools } from "../../../packages/providers/pi/src/server/execution/nativeSearchProvision.ts";

it.runIf(process.env.CI_NATIVE_WINDOWS_SEARCH_WITNESS === "1")(
  "provisions the pinned Windows search resources offline and executes both tools without PATH fallback",
  async () => {
    expect(HostProcess.Platform.defaultValue()).toBe("win32");
    expect(HostProcess.Architecture.defaultValue()).toBe("x64");
    const root = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-native-search-")),
    );
    try {
      const host = NodePath.join(root, "host");
      const baseDir = NodePath.join(root, "base");
      const cwd = NodePath.join(root, "资料 夹");
      await Promise.all([host, baseDir, cwd].map((dir) => NodeFSP.mkdir(dir)));
      await NodeFSP.writeFile(NodePath.join(cwd, "行程.txt"), "cedar bridge\n", "utf8");
      // Acquisition is a build-time operation, using the production checksum verifier.
      const resources = process.env.CI_NATIVE_WINDOWS_SEARCH_RESOURCES;
      if (!resources)
        throw new Error("The native Windows gate must stage its pinned search resources first.");
      await NodeFSP.cp(
        NodePath.join(resources, PI_NATIVE_SEARCH_DIRECTORY),
        NodePath.join(host, PI_NATIVE_SEARCH_DIRECTORY),
        { recursive: true, force: false, errorOnExist: true },
      );
      const agentDir = NodePath.join(baseDir, "pi", "agent");
      const offline = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("Network is unavailable during runtime provisioning."));
      try {
        expect(
          await provisionMissingPiSearchTools({
            baseDir,
            agentDir,
            hostEntry: NodePath.join(host, "bin.mjs"),
            platform: "win32",
            arch: "x64",
            pins: pins.pi.nativeSearch,
          }),
        ).toBe("ready");
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"),
        );
        const run = (tool: "rg" | "fd", args: string[]) =>
          NodeChildProcess.execFileSync(
            NodePath.join(
              agentDir,
              "bin",
              pins.pi.nativeSearch[tool].artifacts["win32-x64"].binary,
            ),
            args,
            {
              cwd,
              env: { ...env, Path: "" },
              encoding: "utf8",
              timeout: 10_000,
              windowsHide: true,
            },
          );
        for (const tool of ["rg", "fd"] as const)
          expect(run(tool, ["--version"])).toContain(pins.pi.nativeSearch[tool].version);
        expect(run("rg", ["--no-config", "--fixed-strings", "cedar bridge", cwd])).toContain(
          "cedar bridge",
        );
        expect(
          run("fd", ["--no-ignore", "--hidden", "--type", "f", "--fixed-strings", "行程.txt", cwd]),
        ).toContain("行程.txt");
        expect(offline).not.toHaveBeenCalled();
      } finally {
        offline.mockRestore();
      }
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);
