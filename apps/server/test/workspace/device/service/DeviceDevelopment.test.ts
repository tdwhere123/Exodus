// @effect-diagnostics nodeBuiltinImport:off -- exercise isolated host executables and filesystem boundaries.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { it, expect } from "@effect/vitest";
import { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { DeviceListInput } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { developOnHost } from "../../../../src/workspace/device/service/DeviceDevelopment.ts";
import type { DeviceReadiness } from "../../../../src/workspace/device/service/DeviceHostCatalog.ts";

const isInput = Schema.is(DeviceListInput);
it.effect(
  "checks installed images, rejects missing ones and verifies creation and project launch on the selected serial",
  () =>
    Effect.gen(function* () {
      const root = NodeFS.mkdtempSync("/tmp/exodus-device-");
      try {
        const sdk = NodePath.join(root, "sdk");
        const run: DeviceReadiness["run"] = (command, args, options) =>
          Effect.sync(() => {
            const result = NodeChildProcess.spawnSync(command, args, {
              env: { HOME: root, ANDROID_HOME: sdk, PATH: "/usr/bin:/bin" },
              encoding: "utf8",
              input: options?.stdin,
            });
            return {
              code: result.status ?? 127,
              stdout: result.stdout ?? "",
              stderr: result.stderr ?? "",
            };
          });
        const host = { hostId: "local", run, nodePath: process.execPath };
        const probe = () => developOnHost(host, { hostId: "local", type: "probe" }, []);
        expect((yield* probe())?.sdk).toBeNull();
        const tool = (file: string, body: string) => {
          const target = NodePath.join(sdk, file);
          NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
          NodeFS.writeFileSync(target, "#!/bin/sh\n" + body, { mode: 0o755 });
        };
        tool("emulator/emulator", 'if [ "$1" = "-list-avds" ]; then cat "$HOME/device"; fi');
        tool(
          "cmdline-tools/latest/bin/avdmanager",
          'read answer; test "$answer" = no && echo "$4" > "$HOME/device"',
        );
        tool(
          "platform-tools/adb",
          'echo "$@" >> "$HOME/calls"; if [ "$3" = install ]; then echo Success; else echo "Status: ok"; fi',
        );
        tool(
          "build-tools/35/aapt",
          `echo "package: name='org.example'"
echo "application-debuggable"
echo "launchable-activity: name='org.example.Main'"`,
        );
        const image = "system-images;android-35;google_apis;x86_64";
        const create = {
          type: "create",
          name: "Phone",
          hostId: "local",
          confirmed: true,
          image,
        } as const;
        expect(isInput({ development: { ...create, name: "../escape" } })).toBe(false);
        expect(isInput({ development: { ...create, confirmed: false } })).toBe(false);
        yield* Effect.flip(developOnHost(host, create, []));
        tool(image.replaceAll(";", "/") + "/system.img", "");
        expect(yield* probe()).toMatchObject({ images: [image], acceleration: true });
        yield* developOnHost(host, create, []);
        const project = { id: ProjectId.make("mobile"), root, title: "Mobile" };
        const install = {
          type: "install",
          openedAt: "2026-12-16T00:00:00Z",
          projectId: project.id,
          root,
          confirmed: true,
          threadId: ThreadId.make("thread"),
          deviceId: "emulator-5554",
          hostId: "local",
        } as const;
        const apk = NodePath.join(
          root,
          "apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk",
        );
        NodeFS.mkdirSync(NodePath.dirname(apk), { recursive: true });
        NodeFS.symlinkSync(NodePath.join(root, "device"), apk);
        yield* Effect.flip(developOnHost(host, install, [project]));
        NodeFS.unlinkSync(apk);
        NodeFS.writeFileSync(apk, "fixture");
        yield* Effect.flip(developOnHost(host, install, []));
        expect(NodeFS.existsSync(NodePath.join(root, "calls"))).toBe(false);
        yield* developOnHost(host, install, [project]);
        yield* developOnHost(host, { ...install, type: "restart" }, [project]);
        yield* Effect.flip(
          developOnHost(
            host,
            { ...install, type: "restart", deviceId: "physical", expoScheme: "sample-dev" },
            [project],
          ),
        );
        yield* developOnHost(host, { ...install, type: "restart", expoScheme: "sample-dev" }, [
          project,
        ]);
        const launch = "-s emulator-5554 shell am start -W -S -n org.example/org.example.Main";
        expect(
          NodeFS.readFileSync(NodePath.join(root, "calls"), "utf8").trim().split("\n"),
        ).toEqual([
          "-s emulator-5554 install -r " + apk,
          launch,
          launch,
          "-s emulator-5554 shell am start -W -S -a android.intent.action.VIEW -p org.example -d sample-dev://expo-development-client/?url=http%3A%2F%2F10.0.2.2%3A8081",
        ]);
      } finally {
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }),
);
