// @effect-diagnostics nodeBuiltinImport:off -- The CLI fixture runs under this test's Node executable.
import * as NodeProcess from "node:process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { prepareManagedLaunch } from "../../../src/host/admission/managedLaunch.ts";
import { layer, PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import { DesktopEngine } from "../../../src/platform/process/scope/desktopOperationScope.ts";
import { layerAvailableHost } from "./resourceAdmission.testkit.ts";

// Replace only the Docker daemon/CLI. Persist its inventory independently of the Host scope.
const cli = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const [home, hostFlag, endpoint, configFlag, config, action, ...args] = process.argv.slice(2);
if(hostFlag!=="--host" || endpoint!=="fixture" || configFlag!=="--config" || !fs.existsSync(config)) process.exit(2);
const state = path.join(home,"inventory");
const fault = fs.readFileSync(path.join(home,"fault"), "utf8");
if (fault==="offline") process.exit(3);
const id = "a".repeat(64);
const digest = "sha256:"+"b".repeat(64);
const load = () => JSON.parse(fs.readFileSync(state, "utf8"));
const option = key => args[args.indexOf(key)+1];
switch (action) {
  case "image": console.log("linux 1 " + digest); break;
  case "create": {
    if (args.at(-2)!==digest || option("--entrypoint")!=="/bin/sleep" || args.at(-1)!=="infinity") process.exit(4);
    const name = option("--name");
    const mounts = args.flatMap((arg,i) => {
      if (arg !== "--mount") return [];
      const [, source, target] = args[i+1].split(",");
      return [{Type:"bind",Source:source.slice("source=".length),Destination:target.slice("target=".length),RW:true}];
    });
    fs.writeFileSync(state, JSON.stringify({
      Id:id, Image:digest, Name:"/"+name,
      State:{Running:true, OOMKilled:false},
      Config:{Labels:{"org.exodus.operation":name},WorkingDir:option("--workdir")},
      HostConfig:{Memory:Number(option("--memory")),MemorySwap:Number(option("--memory-swap")),
        Privileged:false,ReadonlyRootfs:args.includes("--read-only")},
      Mounts:mounts
    }),{flag:"wx"});
    console.log(id); break;
  }
  case "start": if(args[0]!==id) process.exit(5); break;
  case "container": {
    if (args[0]==="ls") {
      if (fs.existsSync(state)) console.log(id+" "+load().Name.slice(1));
    } else {
      const info=load();
      if(fault==="mount") info.Mounts[0].Source=home;
      if(fault==="metadata") info.Mounts[1].Source=home;
      if(fault==="identity") info.Id="c".repeat(64);
      console.log(JSON.stringify(info));
    }
    break;
  }
  case "exec":
    if (args.join(" ") !== id+" /bin/cat /sys/fs/cgroup/memory.max") process.exit(6);
    console.log(fault==="uncapped" ? "max" : load().HostConfig.Memory); break;
  case "rm":
    if (args.join(" ") !== "--force "+id) process.exit(7);
    fs.unlinkSync(state); break;
  default: process.exit(8);
}
`;

it.live(
  "rejects mismatched desktop launches and retains capacity until a disconnected engine is reconciled",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const cwd = path.join(home, "项目");
      const script = path.join(home, "engine.cjs");
      const fault = path.join(home, "fault");
      const inventory = path.join(home, "inventory");
      yield* fs.makeDirectory(cwd);
      yield* fs.writeFileString(script, cli);
      yield* fs.writeFileString(fault, "");
      const admission = layer.pipe(
        Layer.provide(layerAvailableHost),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.HomeDirectory, home),
            Layer.succeed(DesktopEngine, {
              command: NodeProcess.execPath,
              args: [script, home],
              endpoint: "fixture",
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        const prepare = prepareManagedLaunch(broker, fs, path, { cwd, runId: "desktop" });
        for (const failure of ["identity", "mount", "uncapped"]) {
          yield* fs.writeFileString(fault, failure);
          const error = yield* Effect.scoped(Effect.flip(prepare));
          assert.equal(error.reason, "membership_unverified");
          if (failure === "identity") {
            assert.isTrue(yield* fs.exists(inventory));
            assert.equal(
              (yield* SubscriptionRef.get(broker.snapshot)).operations[0]?.phase,
              "cleanup_unknown",
            );
            yield* fs.writeFileString(fault, "");
            assert.isTrue(yield* broker.reconcileStartup());
          }
          assert.isFalse(yield* fs.exists(inventory));
        }
        yield* fs.writeFileString(fault, "");
        const branch = "topic-0123456789abcdef";
        const checkout = path.join(cwd, ".exodus-worktrees", "项目", branch);
        const guest = "/workspace/.exodus-worktrees/项目/" + branch;
        const registration = path.join(cwd, ".git", "worktrees", branch);
        yield* fs.makeDirectory(checkout, { recursive: true });
        yield* fs.makeDirectory(registration, { recursive: true });
        yield* fs.writeFileString(
          path.join(checkout, ".git"),
          "gitdir: /workspace/.git/worktrees/" + branch + "\n",
        );
        const linked = prepareManagedLaunch(broker, fs, path, { cwd: checkout, runId: "checkout" });
        yield* fs.writeFileString(path.join(registration, "gitdir"), "/workspace/other/.git\n");
        assert.equal(
          (yield* Effect.scoped(Effect.flip(linked))).reason,
          "linux_runtime_unavailable",
        );
        assert.isFalse(yield* fs.exists(inventory));
        yield* fs.writeFileString(path.join(registration, "gitdir"), guest + "/.git\n");
        yield* fs.writeFileString(fault, "metadata");
        assert.equal((yield* Effect.scoped(Effect.flip(linked))).reason, "membership_unverified");
        yield* fs.writeFileString(fault, "");
        yield* Effect.scoped(
          Effect.gen(function* () {
            const active = yield* linked;
            assert.equal(active.isolatedExec?.cwd, guest);
            yield* active.supervise(Effect.void);
          }),
        );
        assert.isFalse(yield* fs.exists(inventory));
        const launch = yield* prepare;
        assert.deepEqual(launch.command("git", ["status"]).slice(-5), [
          "exec",
          "-i",
          "a".repeat(64),
          "git",
          "status",
        ]);
        assert.equal(
          (yield* SubscriptionRef.get(broker.snapshot)).operations[0]?.containment,
          "verified",
        );
        yield* fs.writeFileString(fault, "offline");
        const failure = yield* Effect.flip(launch.supervise(Effect.void));
        assert.equal(failure.reason, "cleanup_unknown");
        const snapshot = yield* SubscriptionRef.get(broker.snapshot);
        assert.equal(snapshot.operations[0]?.phase, "cleanup_unknown");
        assert.equal(snapshot.reservedBytes, 1024 ** 3);
      }).pipe(Effect.provide(admission), Effect.scoped);
      assert.isTrue(yield* fs.exists(inventory));
      yield* fs.writeFileString(fault, "");
      yield* Effect.gen(function* () {
        const broker = yield* PhysicalResourceAdmission;
        assert.isTrue(yield* broker.reconcileStartup());
        assert.isFalse(yield* fs.exists(inventory));
        assert.equal((yield* SubscriptionRef.get(broker.snapshot)).reservedBytes, 0);
      }).pipe(Effect.provide(admission));
    }).pipe(Effect.provide(NodeServices.layer)),
);
