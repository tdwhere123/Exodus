// @effect-diagnostics nodeBuiltinImport:off - Drives the real shell installer against a local GitHub fixture.
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

/** The launcher install.sh, `t3 install`, and `t3 update` write; exec by absolute path. */
const launcherScript = (executable: string) =>
  `#!/bin/sh\nexec '${executable.replaceAll("'", "'\\''")}' "$@"\n`;

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("installer home", () => {
  it.each([
    { destination: ".t3", marker: true },
    { destination: ".t3", marker: false },
    { destination: ".pi", marker: true },
    { destination: ".codex", marker: true },
    { destination: ".claude", marker: true },
    { destination: "alias", link: "alias", marker: true },
    { destination: "safe", link: "safe/runtime", marker: true },
    { destination: "safe", link: "safe/cli-runtime/versions", marker: true },
    { destination: "safe", link: "safe/cli-runtime/versions/1.2.3", marker: true },
    { destination: "safe", link: "safe/cli-runtime/versions", marker: false },
    { destination: "safe", link: "safe/runtime", marker: false, dangling: true },
  ])("refuses unsafe destination $destination (link $link, marker $marker)", async (input) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-install-guard-"));
    const version = "1.2.3";
    const leaf = `cli-runtime/versions/${version}`;
    const protectedHome = NodePath.join(root, input.link === undefined ? input.destination : ".t3");
    const protectedTarget = NodePath.join(protectedHome, leaf);
    const marker = NodePath.join(protectedTarget, ".install-complete");
    const protectedFile = NodePath.join(protectedTarget, "keep");
    try {
      await NodeFSP.mkdir(protectedTarget, { recursive: true });
      await NodeFSP.writeFile(protectedFile, "protected fixture");
      if (input.marker) await NodeFSP.writeFile(marker, version);
      if (input.link) {
        const link = NodePath.join(root, input.link);
        const suffix = input.dangling ? "missing" : input.link.split("/").slice(1).join("/");
        await NodeFSP.mkdir(NodePath.dirname(link), { recursive: true });
        await NodeFSP.symlink(NodePath.join(protectedHome, suffix), link);
      }
      const binDir = NodePath.join(root, "bin");
      const result = NodeChildProcess.spawnSync(
        "sh",
        [NodePath.join(import.meta.dirname, "install.sh")],
        {
          env: {
            ...HostProcess.Environment.defaultValue(),
            HOME: root,
            EXODUS_HOME: NodePath.join(root, input.destination),
            EXODUS_VERSION: version,
            EXODUS_INSTALL_BIN_DIR: binDir,
            EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:1",
          },
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(
        /unsafe install destination|cannot resolve install destination/,
      );
      await expect(NodeFSP.stat(binDir)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await NodeFSP.readdir(protectedTarget)).sort()).toEqual(
        input.marker ? [".install-complete", "keep"] : ["keep"],
      );
      expect(await NodeFSP.readFile(protectedFile, "utf8")).toBe("protected fixture");
      if (input.marker) expect(await NodeFSP.readFile(marker, "utf8")).toBe(version);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("installs a relative home from a directory ending in a newline", async () => {
    const temporaryRoot = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-home-")),
    );
    const root = NodePath.join(temporaryRoot, "cwd\n");
    const homeName = "-custom home\\home\n";
    const home = NodePath.join(root, homeName);
    const version = "1.2.3";
    const target = NodePath.join(home, "cli-runtime/versions", version);
    const launcher = NodePath.join(root, "bin/exodus");
    try {
      await NodeFSP.mkdir(target, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(target, ".install-complete"), `${version}\n`);
      await NodeFSP.writeFile(NodePath.join(target, "exodus"), "#!/bin/sh\necho 't3 v1.2.3'\n", {
        mode: 0o755,
      });
      const install = () =>
        NodeChildProcess.spawnSync("sh", [NodePath.resolve(import.meta.dirname, "install.sh")], {
          cwd: root,
          env: {
            ...process.env,
            HOME: root,
            EXODUS_HOME: homeName,
            EXODUS_VERSION: version,
            EXODUS_INSTALL_BIN_DIR: NodePath.dirname(launcher),
            EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:1",
          },
          encoding: "utf8",
        });
      // The second run replaces the launcher the first wrote, newlines in its path and all.
      const first = install();
      expect(first.status, first.stdout + first.stderr).toBe(0);
      const { status, stdout, stderr } = install();
      expect(status, stdout + stderr).toBe(0);
      expect(stderr).toContain(`Installed Exodus ${version}`);
      expect(await NodeFSP.readFile(launcher, "utf8")).toBe(
        launcherScript(NodePath.join(target, "exodus")),
      );
      expect(
        NodeChildProcess.execFileSync(launcher, ["--version"], {
          cwd: NodeOS.tmpdir(),
          encoding: "utf8",
        }).trim(),
      ).toBe("t3 v1.2.3");
    } finally {
      await NodeFSP.rm(temporaryRoot, { recursive: true, force: true });
    }
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("installer channel lookup", () => {
  it("refuses to query GitHub when EXODUS_VERSION is unset", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-index-"));
    try {
      const { code, output } = await new Promise<{ code: number | null; output: string }>(
        (resolve, reject) => {
          const child = NodeChildProcess.spawn(
            "sh",
            [NodePath.resolve(import.meta.dirname, "install.sh")],
            {
              env: {
                ...process.env,
                HOME: root,
                EXODUS_VERSION: "",
                EXODUS_CHANNEL: "stable",
                EXODUS_HOME: NodePath.join(root, "home"),
                EXODUS_INSTALL_BIN_DIR: NodePath.join(root, "bin"),
                EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:9",
              },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let output = "";
          child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.on("error", reject);
          child.on("close", (code) => resolve({ code, output }));
        },
      );
      expect(code, output).not.toBe(0);
      expect(output).toContain("EXODUS_VERSION is not set");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

// regression: #35834
describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "installer archive download",
  () => {
    it.each(["", "/", "///"])("names the 404 archive with mirror suffix %j", async (suffix) => {
      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-archive-"));
      const arch = HostProcess.Architecture.defaultValue() === "arm64" ? "arm64" : "x64";
      const archive = `exodus-1.2.3-linux-${arch}.tar.gz`;
      const requests: Array<string | undefined> = [];
      const releasePath = "/mirror/releases/v1.2.3";
      const server = NodeHttp.createServer((request, response) => {
        requests.push(request.url);
        if (request.url === `${releasePath}/SHA256SUMS`)
          return response.end(`${"0".repeat(64)}  ${archive}\n`);
        response.writeHead(404).end();
      });
      try {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
        const { code, output } = await new Promise<{ code: number | null; output: string }>(
          (resolve, reject) => {
            const child = NodeChildProcess.spawn(
              "sh",
              [NodePath.resolve(import.meta.dirname, "install.sh")],
              {
                env: {
                  ...process.env,
                  HOME: root,
                  EXODUS_CHANNEL: "",
                  EXODUS_VERSION: "1.2.3",
                  EXODUS_HOME: NodePath.join(root, "home"),
                  EXODUS_INSTALL_BIN_DIR: NodePath.join(root, "bin"),
                  EXODUS_RELEASE_BASE_URL: `http://127.0.0.1:${address.port}/mirror/releases${suffix}`,
                },
                stdio: ["ignore", "pipe", "pipe"],
              },
            );
            let output = "";
            child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
            child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
            child.on("error", reject);
            child.on("close", (code) => resolve({ code, output }));
          },
        );
        expect(requests).toEqual([`${releasePath}/SHA256SUMS`, `${releasePath}/${archive}`]);
        expect(code, output).not.toBe(0);
        expect(output).toMatch(new RegExp(`exodus install: .*${archive.replaceAll(".", "\\.")}`));
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    });
  },
);

/** Runs an installer for a version that is already unpacked, so only the Exodus command step runs. */
async function installOver(input: {
  readonly script: "install.sh" | "install.ps1";
  readonly home: string;
  readonly binDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}) {
  const target = NodePath.join(input.home, "cli-runtime", "versions", "1.2.3");
  await NodeFSP.mkdir(target, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(target, ".install-complete"), "1.2.3\n");
  const installer = NodePath.resolve(import.meta.dirname, input.script);
  const [command, args] =
    input.script === "install.sh"
      ? ["sh", [installer]]
      : ["powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer]];
  const result = NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    env: {
      ...process.env,
      HOME: NodePath.dirname(NodePath.resolve(input.home)),
      USERPROFILE: NodePath.dirname(NodePath.resolve(input.home)),
      EXODUS_CHANNEL: "",
      EXODUS_VERSION: "1.2.3",
      EXODUS_HOME: input.home,
      EXODUS_INSTALL_BIN_DIR: input.binDir,
      EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:9",
      ...input.env,
    },
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}`, target };
}

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("install.sh t3 command", () => {
  it("replaces only this home's own launchers and prints a PATH command", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-link-"));
    try {
      const home = NodePath.join(root, "home");
      const binDir = NodePath.join(root, "bin");
      const link = NodePath.join(binDir, "exodus");
      await NodeFSP.mkdir(binDir, { recursive: true });

      await NodeFSP.writeFile(link, "#!/bin/sh\necho mine\n");
      const foreign = await installOver({ script: "install.sh", home, binDir });
      expect(foreign.code).not.toBe(0);
      expect(foreign.output).toContain(`another exodus is already at ${link}`);
      expect(await NodeFSP.readFile(link, "utf8")).toBe("#!/bin/sh\necho mine\n");
      // Not even from inside the versions folder, where `.` would resolve into it.
      const fromVersions = await installOver({
        script: "install.sh",
        home,
        binDir,
        cwd: foreign.target,
      });
      expect(fromVersions.code).not.toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe("#!/bin/sh\necho mine\n");

      // A link that only looks like it points into versions (join() would normalize the ..).
      await NodeFSP.rm(link);
      await NodeFSP.mkdir(NodePath.join(home, "other"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(home, "other/exodus"), "#!/bin/sh\n");
      await NodeFSP.symlink(`${home}/cli-runtime/versions/../../other/exodus`, link);
      const climbing = await installOver({ script: "install.sh", home, binDir });
      expect(climbing.code).not.toBe(0);
      expect(await NodeFSP.readlink(link)).toBe(`${home}/cli-runtime/versions/../../other/exodus`);

      // Only `<version>/exodus` counts, not another program inside a version.
      await NodeFSP.rm(link);
      await NodeFSP.symlink(NodePath.join(home, "cli-runtime/versions/1.0.0/helper"), link);
      const sibling = await installOver({ script: "install.sh", home, binDir });
      expect(sibling.code).not.toBe(0);
      expect(await NodeFSP.readlink(link)).toBe(
        NodePath.join(home, "cli-runtime/versions/1.0.0/helper"),
      );

      // An upgrade over an older version's link, written through a symlinked T3 home.
      await NodeFSP.rm(link);
      await NodeFSP.symlink(NodePath.join(home, "cli-runtime/versions/1.0.0/exodus"), link);
      await NodeFSP.symlink(home, NodePath.join(root, "alias"));
      const upgrade = await installOver({
        script: "install.sh",
        home: NodePath.join(root, "alias"),
        binDir,
        env: { HOME: root, SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" },
      });
      expect(upgrade.code, upgrade.output).toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe(
        launcherScript(NodePath.join(root, "alias/cli-runtime/versions/1.2.3/exodus")),
      );
      expect(upgrade.output).toContain(
        `printf '\\n%s\\n' 'export PATH="$PATH:$HOME/bin"' >> ~/.zshrc`,
      );

      // Containers and CI often have no SHELL; `set -u` must not stop the installer there.
      const noShell = await installOver({
        script: "install.sh",
        home,
        binDir,
        env: { HOME: root, SHELL: undefined, PATH: "/usr/bin:/bin" },
      });
      expect(noShell.code, noShell.output).toBe(0);
      expect(noShell.output).toContain(`Add ${binDir} to your PATH`);

      // Its folder on PATH with a trailing slash is still this t3, not another one.
      const slashed = await installOver({
        script: "install.sh",
        home,
        binDir,
        env: { HOME: root, PATH: `${binDir}/:/usr/bin:/bin` },
      });
      expect(slashed.code, slashed.output).toBe(0);
      expect(slashed.output).toContain("Run exodus to use Exodus here");

      // A relative folder is made absolute, so the PATH command never follows the working directory.
      const relative = await installOver({
        script: "install.sh",
        home,
        binDir: "bin",
        cwd: root,
        env: { HOME: root, SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" },
      });
      expect(relative.code, relative.output).toBe(0);
      expect(relative.output).toContain(`'export PATH="$PATH:$HOME/bin"'`);

      // A launcher script someone edited is theirs now.
      const edited = `${launcherScript(NodePath.join(home, "cli-runtime/versions/1.2.3/exodus"))}# mine\n`;
      await NodeFSP.writeFile(link, edited);
      const overEdited = await installOver({ script: "install.sh", home, binDir });
      expect(overEdited.code).not.toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe(edited);

      await NodeFSP.rm(link);
      await NodeFSP.symlink(NodePath.join(home, "bin/exodus"), link);
      const overDesktop = await installOver({
        script: "install.sh",
        home: `${home}//`,
        binDir: `${binDir}/`,
      });
      expect(overDesktop.code, overDesktop.output).toBe(0);
      expect(await NodeFSP.readFile(link, "utf8")).toBe(
        launcherScript(NodePath.join(home, "cli-runtime/versions/1.2.3/exodus")),
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "win32")("install.ps1 t3 command", () => {
  it("replaces only its own exodus.cmd, also in non-ASCII and bracketed paths", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-ps1-"));
    try {
      // Windows PowerShell 5.1 reads files as ANSI by default and expands wildcards in paths.
      const home = NodePath.join(root, "José", ".exodus");
      const binDir = NodePath.join(root, "bin[t3]");
      const shim = NodePath.join(binDir, "exodus.cmd");
      await NodeFSP.mkdir(binDir, { recursive: true });

      const desktopShim = '@echo off\r\n"C:\\Program Files\\T3 Code\\T3 Code.exe" "x" %*\r\n';
      await NodeFSP.writeFile(shim, desktopShim);
      const foreign = await installOver({ script: "install.ps1", home, binDir });
      expect(foreign.code).not.toBe(0);
      expect(foreign.output).toContain("another exodus is already at");
      expect(await NodeFSP.readFile(shim, "utf8")).toBe(desktopShim);

      // A hand-edited wrapper may set its own environment; replacing it would drop that.
      const edited = `@echo off\r\nset "EXODUS_HOME=D:\\other"\r\n"${NodePath.join(home, "cli-runtime", "versions", "1.0.0", "exodus.exe")}" %*`;
      await NodeFSP.writeFile(shim, edited, "utf8");
      const wrapper = await installOver({ script: "install.ps1", home, binDir });
      expect(wrapper.code).not.toBe(0);
      expect(await NodeFSP.readFile(shim, "utf8")).toBe(edited);

      const climbing = `@echo off\r\n"${NodePath.join(home, "cli-runtime", "versions")}\\..\\other\\exodus.exe" %*`;
      await NodeFSP.writeFile(shim, climbing, "utf8");
      const outside = await installOver({ script: "install.ps1", home, binDir });
      expect(outside.code).not.toBe(0);
      expect(await NodeFSP.readFile(shim, "utf8")).toBe(climbing);

      const older = NodePath.join(home, "cli-runtime", "versions", "1.0.0", "exodus.exe");
      await NodeFSP.writeFile(shim, `@echo off\r\n"${older}" %*`, "utf8");
      const upgrade = await installOver({ script: "install.ps1", home, binDir });
      expect(upgrade.code, upgrade.output).toBe(0);
      expect(await NodeFSP.readFile(shim, "utf8")).toContain(
        NodePath.join(upgrade.target, "exodus.exe"),
      );

      const again = await installOver({ script: "install.ps1", home, binDir });
      expect(again.code, again.output).toBe(0);
      expect(
        await NodeFSP.readFile(NodePath.join(home, "cli-runtime", "release-source"), "utf8"),
      ).toBe(`stable\nhttp://127.0.0.1:9\n${process.env.EXODUS_RELEASE_REPOSITORY ?? ""}\n`);

      // Another t3 first on PATH still runs, so the installer names this one in full.
      const otherBin = NodePath.join(root, "other");
      await NodeFSP.mkdir(otherBin);
      await NodeFSP.writeFile(NodePath.join(otherBin, "exodus.cmd"), "@echo off\r\n");
      // Windows spells it Path; a second PATH key would be ambiguous.
      const pathKey =
        Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
      const shadowed = await installOver({
        script: "install.ps1",
        home,
        binDir,
        env: { [pathKey]: `${otherBin};${process.env[pathKey] ?? ""}` },
      });
      expect(shadowed.code, shadowed.output).toBe(0);
      expect(shadowed.output).toContain(
        `Another exodus at ${NodePath.join(otherBin, "exodus.cmd")} runs first`,
      );

      // Its own folder on PATH with a trailing separator is already on PATH.
      const slashed = await installOver({
        script: "install.ps1",
        home,
        binDir,
        env: { [pathKey]: `${binDir}\\;${process.env[pathKey] ?? ""}` },
      });
      expect(slashed.code, slashed.output).toBe(0);
      expect(slashed.output).toContain("to use Exodus here");
      // The same when the install folder itself is given with a trailing separator.
      const bothSlashed = await installOver({
        script: "install.ps1",
        home,
        binDir: `${binDir}\\`,
        env: { [pathKey]: `${binDir}\\;${process.env[pathKey] ?? ""}` },
      });
      expect(bothSlashed.code, bothSlashed.output).toBe(0);
      expect(bothSlashed.output).toContain("to use Exodus here");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("installer checksum", () => {
  it.each(
    ["home\\data", "home\ndata"].flatMap((homeName) =>
      [true, false].map((validChecksum) => ({ homeName, validChecksum })),
    ),
  )(
    "verifies home $homeName with valid checksum $validChecksum",
    async ({ homeName, validChecksum }) => {
      const availableTools = ["sha256sum", "shasum"].filter(
        (tool) =>
          NodeChildProcess.spawnSync("sh", ["-c", 'command -v "$1"', "sh", tool]).status === 0,
      );
      expect(availableTools.length).toBeGreaterThan(0);
      for (const checksumTool of availableTools) {
        const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-checksum-"));
        const home = NodePath.join(root, homeName);
        const version = "1.2.3";
        const stem = `exodus-${version}-linux-${HostProcess.Architecture.defaultValue()}`;
        const archiveName = `${stem}.tar.gz`;
        const server = NodeHttp.createServer();
        try {
          const tools = NodePath.join(root, "tools");
          await NodeFSP.mkdir(tools);
          for (const command of [
            "sh",
            "uname",
            "tar",
            "gzip",
            "cut",
            "curl",
            "grep",
            "mkdir",
            "mktemp",
            "rm",
            "mv",
            "ln",
            "chmod",
            "sed",
            checksumTool,
          ]) {
            const executable = NodeChildProcess.execFileSync(
              "sh",
              ["-c", 'command -v "$1"', "sh", command],
              { encoding: "utf8" },
            ).trim();
            await NodeFSP.symlink(executable, NodePath.join(tools, command));
          }
          await NodeFSP.mkdir(NodePath.join(root, stem));
          await NodeFSP.writeFile(
            NodePath.join(root, stem, "exodus"),
            "#!/bin/sh\necho 't3 v1.2.3'\n",
            { mode: 0o755 },
          );
          const archivePath = NodePath.join(root, archiveName);
          NodeChildProcess.execFileSync("tar", ["-czf", archivePath, "-C", root, stem]);
          const archive = await NodeFSP.readFile(archivePath);
          const digest = NodeCrypto.createHash("sha256").update(archive).digest("hex");
          server.on("request", (request, response) => {
            if (request.url === `/mirror/v${version}/SHA256SUMS`) {
              response.end(`${validChecksum ? digest : "0".repeat(64)}  ${archiveName}\n`);
            } else if (request.url === `/mirror/v${version}/${archiveName}`) {
              response.end(archive);
            } else {
              response.writeHead(404).end();
            }
          });
          await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
          const address = server.address();
          if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
          const { code, output } = await new Promise<{ code: number | null; output: string }>(
            (resolve, reject) => {
              const child = NodeChildProcess.spawn(
                "sh",
                [NodePath.resolve(import.meta.dirname, "install.sh")],
                {
                  env: {
                    ...process.env,
                    HOME: root,
                    PATH: tools,
                    EXODUS_VERSION: version,
                    EXODUS_HOME: home,
                    EXODUS_INSTALL_BIN_DIR: NodePath.join(root, "bin"),
                    EXODUS_RELEASE_BASE_URL: `http://127.0.0.1:${address.port}/mirror///`,
                  },
                  stdio: ["ignore", "pipe", "pipe"],
                },
              );
              let output = "";
              child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
              child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
              child.on("error", reject);
              child.on("close", (code) => resolve({ code, output }));
            },
          );
          const versions = NodePath.join(home, "cli-runtime/versions");
          if (validChecksum) {
            expect(code, `${checksumTool}: ${output}`).toBe(0);
            expect(
              await NodeFSP.readFile(NodePath.join(versions, version, ".install-complete"), "utf8"),
            ).toBe("1.2.3\n");
            expect(
              await NodeFSP.readFile(NodePath.join(home, "cli-runtime/release-source"), "utf8"),
            ).toBe(
              `stable\nhttp://127.0.0.1:${address.port}/mirror\n${process.env.EXODUS_RELEASE_REPOSITORY ?? ""}\n`,
            );
            expect(
              NodeChildProcess.execFileSync(NodePath.join(root, "bin/exodus"), ["--version"], {
                encoding: "utf8",
              }).trim(),
            ).toBe("t3 v1.2.3");
          } else {
            expect(code).not.toBe(0);
            expect(output).toContain("checksum mismatch");
            expect(output).not.toContain("Installed Exodus");
            expect(await NodeFSP.readdir(versions)).toEqual([]);
          }
        } finally {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await NodeFSP.rm(root, { recursive: true, force: true });
        }
      }
    },
  );
});

// regression: #38234
describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("concurrent installers", () => {
  it("publishes one runtime without nesting the other install's staging directory", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-concurrent-"));
    const version = "1.2.3";
    const stem = `exodus-${version}-linux-${HostProcess.Architecture.defaultValue()}`;
    const archiveName = `${stem}.tar.gz`;
    const target = NodePath.join(root, "home/cli-runtime/versions", version);
    const waiting = new Map<string, NodeHttp.ServerResponse>();
    const server = NodeHttp.createServer();
    try {
      const tools = NodePath.join(root, "tools");
      await NodeFSP.mkdir(tools);
      await NodeFSP.mkdir(NodePath.join(root, stem));
      await NodeFSP.writeFile(
        NodePath.join(root, stem, "exodus"),
        "#!/bin/sh\necho 't3 v1.2.3'\n",
        {
          mode: 0o755,
        },
      );
      const archivePath = NodePath.join(root, archiveName);
      NodeChildProcess.execFileSync("tar", ["-czf", archivePath, "-C", root, stem]);
      const archive = await NodeFSP.readFile(archivePath);
      const digest = NodeCrypto.createHash("sha256").update(archive).digest("hex");
      server.on("request", (request, response) => {
        if (request.url?.startsWith("/ready/")) {
          waiting.set(request.url.slice(7), response);
          if (waiting.size === 2) waiting.get("first")!.end("go");
        } else if (request.url === "/published") {
          waiting.get("second")!.end("go");
          response.end("ok");
        } else {
          response.end(
            request.url?.endsWith("/SHA256SUMS") ? `${digest}  ${archiveName}\n` : archive,
          );
        }
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
      const origin = `http://127.0.0.1:${address.port}`;
      const realMv = NodeChildProcess.execFileSync("sh", ["-c", "command -v mv"], {
        encoding: "utf8",
      }).trim();
      // Hold publication until both installers have removed the destination, then let them rename in order.
      const wrapper = NodePath.join(tools, "mv.mjs");
      await NodeFSP.writeFile(
        wrapper,
        `
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
// Only the runtime-directory publication belongs to this rendezvous. Later
// launcher and release-source renames must not replace a participant's response.
const publishRuntime = args.length === 2 && args[1] === ${JSON.stringify(target)};
if (publishRuntime) await fetch(process.env.EXODUS_TEST_ORIGIN + '/ready/' + process.env.EXODUS_TEST_INSTALLER);
execFileSync(${JSON.stringify(realMv)}, args);
if (publishRuntime && process.env.EXODUS_TEST_INSTALLER === 'first') await fetch(process.env.EXODUS_TEST_ORIGIN + '/published');
`,
      );
      await NodeFSP.writeFile(
        NodePath.join(tools, "mv"),
        `#!/bin/sh\nexec '${process.execPath}' '${wrapper}' "$@"\n`,
        { mode: 0o755 },
      );
      const install = (id: string) =>
        new Promise<{ code: number | null; output: string }>((resolve, reject) => {
          const child = NodeChildProcess.spawn(
            "sh",
            [NodePath.join(import.meta.dirname, "install.sh")],
            {
              env: {
                ...process.env,
                HOME: root,
                PATH: `${tools}:${process.env.PATH}`,
                EXODUS_VERSION: version,
                EXODUS_HOME: NodePath.join(root, "home"),
                EXODUS_INSTALL_BIN_DIR: NodePath.join(root, "bin", id),
                EXODUS_RELEASE_BASE_URL: origin,
                EXODUS_TEST_ORIGIN: origin,
                EXODUS_TEST_INSTALLER: id,
              },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let output = "";
          child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
          child.on("error", reject);
          child.on("close", (code) => resolve({ code, output }));
        });
      const results = await Promise.all([install("first"), install("second")]);
      expect([...waiting.keys()].sort()).toEqual(["first", "second"]);
      for (const result of results) expect(result.code, result.output).toBe(0);
      expect(
        (await NodeFSP.readdir(target)).filter((name) => name.startsWith(".staging-")),
        "concurrent installs must not leave a nested runtime",
      ).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "documented fresh install command",
  () => {
    it("succeeds against a local mock release server using the command printed by the install CLI", async () => {
      const repoRoot = NodePath.resolve(import.meta.dirname, "../..");
      const cliInstallSource = await NodeFSP.readFile(
        NodePath.join(repoRoot, "apps/server/src/transport/cli/commands/lifecycle/install.ts"),
        "utf8",
      );
      const docCommand =
        "EXODUS_RELEASE_BASE_URL=<mirror-url> EXODUS_VERSION=<version> ./scripts/distribution/install.sh";
      expect(cliInstallSource).toContain(docCommand);

      const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-fresh-install-"));
      const version = "1.2.3";
      const stem = `exodus-${version}-linux-${HostProcess.Architecture.defaultValue()}`;
      const archiveName = `${stem}.tar.gz`;
      const server = NodeHttp.createServer();
      try {
        await NodeFSP.mkdir(NodePath.join(root, stem));
        await NodeFSP.writeFile(
          NodePath.join(root, stem, "exodus"),
          "#!/bin/sh\necho 'exodus 1.2.3'\n",
          { mode: 0o755 },
        );
        const archivePath = NodePath.join(root, archiveName);
        NodeChildProcess.execFileSync("tar", ["-czf", archivePath, "-C", root, stem]);
        const archive = await NodeFSP.readFile(archivePath);
        const digest = NodeCrypto.createHash("sha256").update(archive).digest("hex");
        server.on("request", (request, response) => {
          if (request.url === `/v${version}/SHA256SUMS`) {
            response.end(`${digest}  ${archiveName}\n`);
            return;
          }
          if (request.url === `/v${version}/${archiveName}`) {
            response.end(archive);
            return;
          }
          response.writeHead(404).end();
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
        const origin = `http://127.0.0.1:${address.port}`;
        const home = NodePath.join(root, "home");
        const binDir = NodePath.join(root, "bin");
        const command = docCommand.replace("<mirror-url>", origin).replace("<version>", version);
        const result = await new Promise<{ status: number | null; output: string }>(
          (resolve, reject) => {
            const child = NodeChildProcess.spawn("sh", ["-c", command], {
              cwd: repoRoot,
              env: {
                ...process.env,
                HOME: home,
                EXODUS_HOME: home,
                EXODUS_INSTALL_BIN_DIR: binDir,
                EXODUS_CHANNEL: "",
                EXODUS_VERSION: "",
                EXODUS_RELEASE_BASE_URL: "",
              },
              stdio: ["ignore", "pipe", "pipe"],
            });
            let output = "";
            child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
            child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
            child.on("error", reject);
            child.on("close", (status) => resolve({ status, output }));
          },
        );
        expect(result.status, result.output).toBe(0);
        expect(result.output).toContain(`Installed Exodus ${version}`);
        expect(
          NodeChildProcess.execFileSync(NodePath.join(binDir, "exodus"), ["--version"], {
            encoding: "utf8",
          }).trim(),
        ).toBe("exodus 1.2.3");
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    });
  },
);
