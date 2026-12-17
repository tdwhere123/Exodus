// @effect-diagnostics nodeBuiltinImport:off -- local APKs must resolve inside the granted real directory.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  DeviceHostUnavailableError,
  LOCAL_DEVICE_HOST_ID,
  type DeviceListInput,
  type DeviceServiceState,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { DeviceReadiness } from "./DeviceHostCatalog.ts";

export type DevelopmentRequest = NonNullable<DeviceListInput["development"]>;
export type DevelopmentReport = NonNullable<DeviceServiceState["development"]>;

// Execute the same fixed probe through the host's Node runtime, including over SSH.
// No project code, login shell interpolation or SDK downloads.
const inventory = String.raw`
const fs = require("node:fs"), path = require("node:path");
const home = require("node:os").homedir();
const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(home,"Android/Sdk"), path.join(home,"Library/Android/sdk")];
const sdk = roots.find(root => root && path.isAbsolute(root) && fs.existsSync(root)) || null;
function files(dir) {
 if (!fs.existsSync(dir)) return [];
 return fs.readdirSync(dir,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>entry.name);
}
function binary(file) {
 if (!sdk) return null;
 const full = path.join(sdk,file);
 try { if(!fs.statSync(full).isFile()) return null; fs.accessSync(full,fs.constants.X_OK); return full; } catch { return null; }
}
const images = [];
let aapt = null;
if (sdk) {
 const base = path.join(sdk,"system-images");
 for(const api of files(base)) for(const tag of files(path.join(base,api))) for(const abi of files(path.join(base,api,tag))) {
  if ([api,tag,abi].every(s=>/^[\w.-]+$/.test(s)) && fs.existsSync(path.join(base,api,tag,abi,"system.img"))) images.push(["system-images",api,tag,abi].join(";"));
 }
 aapt = files(path.join(sdk,"build-tools")).sort((a,b)=>b.localeCompare(a,"en",{numeric:true})).map(v=>binary("build-tools/"+v+"/aapt")).find(Boolean) || null;
}
let kvm=null;
if(process.platform==="linux"){try{fs.accessSync("/dev/kvm",fs.constants.R_OK|fs.constants.W_OK);kvm=true;}catch{kvm=false;}}
console.log(JSON.stringify({kvm,sdk,images,aapt,adb:binary("platform-tools/adb"),emulator:binary("emulator/emulator"),manager:binary("cmdline-tools/latest/bin/avdmanager"),mac:process.platform==="darwin"}));
`;
const nullable = Schema.NullOr(Schema.String);
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      sdk: nullable,
      kvm: Schema.NullOr(Schema.Boolean),
      images: Schema.Array(Schema.String),
      aapt: nullable,
      adb: nullable,
      emulator: nullable,
      manager: nullable,
      mac: Schema.Boolean,
    }),
  ),
);

export const developOnHost = Effect.fn("DeviceDevelopment.run")(function* (
  ready: Pick<DeviceReadiness, "hostId" | "nodePath" | "run">,
  request: DevelopmentRequest,
  projects: DevelopmentReport["projects"],
) {
  const { hostId, run } = ready;
  const failure = (reason: string) => new DeviceHostUnavailableError({ hostId, reason });
  const probe = yield* run(ready.nodePath, ["-e", inventory]);
  if (probe.code !== 0) return yield* failure("SDK inspection failed.");
  const tools = yield* decode(probe.stdout).pipe(
    Effect.mapError(() => failure("Invalid SDK inventory.")),
  );
  if (request.type === "probe") {
    const acceleration = tools.emulator ? yield* run(tools.emulator, ["-accel-check"]) : null;
    const ios = tools.mac ? yield* run("xcrun", ["simctl", "list", "runtimes", "available"]) : null;
    return {
      sdk: tools.sdk,
      kvm: tools.kvm,
      images: tools.images,
      adb: !!tools.adb,
      emulator: !!tools.emulator,
      manager: !!tools.manager,
      buildTools: !!tools.aapt,
      acceleration:
        acceleration === null || acceleration.code === 124 ? null : acceleration.code === 0,
      ios:
        ios === null
          ? null
          : ios.code === 0
            ? ios.stdout
                .split("\n")
                .filter((line) => line.startsWith("iOS "))
                .join("\n")
            : "",
      projects,
    } satisfies DevelopmentReport;
  }
  if (request.type === "create") {
    if (!tools.manager || !tools.emulator || !tools.adb || !tools.images.includes(request.image))
      return yield* failure(
        "Install the selected system image, emulator, platform and command-line tools first.",
      );
    const result = yield* run(
      tools.manager,
      ["create", "avd", "-n", request.name, "-k", request.image],
      { stdin: "no\n", timeoutMs: 60000 },
    );
    if (result.code !== 0)
      return yield* failure(
        "AVD creation failed. Check Java, the image and the device name before retrying.",
      );
    const list = yield* run(tools.emulator, ["-list-avds"]);
    if (list.code !== 0 || !list.stdout.split(/\r?\n/).includes(request.name))
      return yield* failure("Creation unverified. Refresh devices before retrying.");
    return;
  }
  if (
    hostId !== LOCAL_DEVICE_HOST_ID ||
    !projects.some((p) => p.id === request.projectId && p.root === request.root)
  )
    return yield* failure("Project access unavailable.");
  if (!tools.adb || !tools.aapt)
    return yield* failure("Install Android SDK Build-Tools and Platform-Tools.");
  const apk = yield* Effect.tryPromise({
    try: async () => {
      const root = await NodeFSP.realpath(request.root);
      for (const sub of ["", "apps/mobile"]) {
        const candidate = NodePath.join(
          root,
          sub,
          "android/app/build/outputs/apk/debug/app-debug.apk",
        );
        const resolved = await NodeFSP.realpath(candidate).catch(() => null);
        if (resolved === candidate && (await NodeFSP.stat(candidate)).isFile()) return candidate;
      }
      throw new Error("Missing debug APK");
    },
    catch: () =>
      failure(
        "Build android/app/build/outputs/apk/debug/app-debug.apk in the project or apps/mobile first.",
      ),
  });
  const manifest = yield* run(tools.aapt, ["dump", "badging", apk]);
  const app = manifest.stdout.match(/^package: name='([\w.]+)'/m)?.[1];
  const activity = manifest.stdout.match(/^launchable-activity: name='([\w.]+)'/m)?.[1];
  if (manifest.code !== 0 || !app || !activity || !/^application-debuggable/m.test(manifest.stdout))
    return yield* failure("Expected a debuggable APK with a launcher activity.");
  const target = ["-s", request.deviceId];
  if (
    request.expoScheme &&
    (request.type !== "restart" || !/^emulator-[0-9]+$/.test(request.deviceId))
  )
    return yield* failure("Expo localhost requires a local Android emulator.");
  if (request.type === "install") {
    const install = yield* run(tools.adb, [...target, "install", "-r", apk], { timeoutMs: 120000 });
    if (install.code !== 0 || !/^Success\s*$/m.test(install.stdout))
      return yield* failure("Installation unverified. Check the device before retrying.");
  }
  const launch = yield* run(tools.adb, [
    ...target,
    "shell",
    "am",
    "start",
    "-W",
    "-S",
    ...(request.expoScheme
      ? [
          "-a",
          "android.intent.action.VIEW",
          "-p",
          app,
          "-d",
          request.expoScheme + "://expo-development-client/?url=http%3A%2F%2F10.0.2.2%3A8081",
        ]
      : ["-n", app + "/" + activity]),
  ]);
  if (launch.code !== 0 || !/^Status: ok\s*$/m.test(launch.stdout))
    return yield* failure("Launch unverified. Check the installed app and device.");
});
